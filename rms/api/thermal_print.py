"""POS print actions. Destination and content always come from the authorized source."""

import json
import uuid

import frappe
from rms.registers import current_printer
from frappe import _
from frappe.utils import cint

from rms import local_print, receipt_format, thermal
from rms.api import pos
from rms.print_queue import ACTIVE, JOB, key, next_sequence


def status_row(name):
	# Polling cashiers only need queue metadata. Frozen HTML and bitmaps can be large.
	row = frappe.db.get_value(JOB, name, [
		"name", "print_device", "usb_terminal", "destination", "status", "endpoint_key",
		"queue_sequence", "last_error", "next_attempt_at", "copy_of", "store", "requested_by",
		"cashier_session", "document_type",
	], as_dict=True)
	if not row:
		frappe.throw(_("Print job does not exist."), frappe.DoesNotExistError)
	return row


def job_status(job):
	ahead = 0
	if job.status == "Queued":
		ahead = frappe.db.count(
			JOB,
			{
				"endpoint_key": job.endpoint_key,
				"status": ["in", ACTIVE],
				"queue_sequence": ["<", job.queue_sequence],
			},
		)
	return dict(
		name=job.name,
		printer=job.print_device,
		workstation_usb=bool(job.get("usb_terminal") and frappe.parse_json(job.destination or "{}").get("print_method") == "Browser print dialog"),
		status=job.status,
		ahead=ahead,
		error=job.last_error,
		next_attempt=job.next_attempt_at,
		copy_of=job.copy_of,
	)


def _can_view(job):
	pos.assert_store_access(job.store)
	if {"POS Manager", "System Manager"}.intersection(
		frappe.get_roles()
	) or frappe.session.user == "Administrator":
		return
	if job.document_type == "POS Invoice" and pos.can_view_all_invoices():
		return
	if job.requested_by != frappe.session.user and not (
		job.cashier_session
		and frappe.db.get_value("Cashier Session", job.cashier_session, "user") == frappe.session.user
	):
		frappe.throw(_("This print job belongs to another cashier."), frappe.PermissionError)


@frappe.whitelist()
def status(name):
	job = status_row(name)
	_can_view(job)
	return job_status(job)


def validate_profile(doc, method=None):
	device = doc.get("rms_receipt_printer")
	if device and not frappe.db.exists("Network Printer Settings", device):
		frappe.throw(_("Choose an existing Network Printer Settings record."))


def settings(profile):
	config = frappe.db.get_value(
		"POS Profile", profile, ["rms_receipt_printer", "rms_auto_receipt"], as_dict=True
	)
	if config:
		linked = current_printer()
		config.rms_receipt_printer = linked or pos.cashier_printer_settings().default_printer or config.rms_receipt_printer
		config.local_usb = not linked and local_print.selected(config.rms_receipt_printer)
	return config


def _new(doctype, source, session, device, identifier, rows, **extra):
	return frappe.get_doc(
		dict(
			doctype=JOB,
			document_type=doctype,
			document_name=source,
			store=session.store,
			cashier_session=session.name,
			print_device=device,
			idempotency_key=identifier,
			snapshot=frappe.as_json(rows),
			format_version=rows.get("format") if isinstance(rows, dict) else None,
			**extra,
		)
	).insert(ignore_permissions=True)


@frappe.whitelist(methods=["POST"])
def test_printer(store: str, expected_printer: str):
	from rms.rms.doctype.pos_user.pos_user import validate_default_printer

	pos.require_pos_role()
	pos.assert_store_access(store)
	config = settings(pos.get_pos_profile_for_store(store))
	device = config and config.rms_receipt_printer
	if not device or device != expected_printer:
		frappe.throw(_("Printer settings changed. Refresh the POS and check the selected printer."))
	validate_default_printer(device)
	if config.local_usb:
		frappe.throw(_("Use Test print on the USB workstation."))
	rows = [
		thermal.line("Printer test / اختبار الطابعة", "heading"),
		thermal.line(device),
		thermal.line(store),
		thermal.line(frappe.utils.now()),
	]
	job = _new("Network Printer Settings", device, frappe._dict(store=store), device, key("printer-test", uuid.uuid4()), rows)
	return job_status(job)


def _original(invoice, session, device, order=None, guest=None):
	# All paths (payment, history, and two tabs) take the same source-row lock.
	frappe.db.get_value("POS Invoice", invoice.name, "name", for_update=True)
	sequence = next_sequence()
	identifier = key("receipt", invoice.name)
	existing = frappe.db.get_value(JOB, {"idempotency_key": identifier}, "name", for_update=True)
	if existing:
		return frappe.get_doc(JOB, existing, for_update=True)
	try:
		rows = receipt_format.snapshot(
			invoice, session.store, session.user, order.dining_table if order else None, guest
		)
	except Exception as exc:
		# A rendering error must leave a visible audit record and a completed sale.
		rows = [thermal.line(invoice.name)]
		job = _new("POS Invoice", invoice.name, session, device, identifier, rows, queue_sequence=sequence)
		job.db_set(
			{
				"status": "Failed",
				"delivery_phase": "Snapshot failed",
				"last_error": f"Could not format invoice {invoice.name}: {exc}",
				"completed_at": frappe.utils.now_datetime(),
			}
		)
		return job
	return _new("POS Invoice", invoice.name, session, device, identifier, rows, queue_sequence=sequence)


def after_payment(invoice, session, order=None, guest=None, requested=False):
	config = settings(invoice.pos_profile)
	if config and config.local_usb:
		return None
	if config and config.rms_receipt_printer and (requested or config.rms_auto_receipt):
		frappe.db.savepoint("thermal_receipt")
		try:
			return job_status(_original(invoice, session, config.rms_receipt_printer, order, guest))
		except Exception:
			frappe.db.rollback(save_point="thermal_receipt")
			frappe.log_error(title=f"Automatic receipt unavailable for {invoice.name}")
			return {
				"status": "Failed",
				"printer": config.rms_receipt_printer,
				"error": _("Payment recorded. Open the invoice in Sales History to request its receipt."),
			}


def invoice_context(order_name, invoice_name, return_name=None, lookup=False):
	if return_name:
		ret = frappe.get_doc("POS Return", return_name)
		pos.assert_store_access(ret.store)
		if not pos.can_view_all_invoices():
			ret.check_permission("read")
			if not any(
				pos.can_view_session_invoices(name)
				for name in (ret.cashier_session, pos.get_invoice_session(ret.source_pos_invoice))
			):
				frappe.throw(_("Receipt outside your sales history."), frappe.PermissionError)
		if ret.status != "Approved" or ret.return_pos_invoice != invoice_name:
			frappe.throw(_("Choose the approved return invoice."))
		return (
			frappe.get_doc("POS Invoice", invoice_name),
			frappe.get_doc("Cashier Session", ret.cashier_session),
			None,
			None,
		)
	invoice, session_name, order = pos.receipt_source(order_name, invoice_name, lookup=lookup)
	session = frappe.get_doc("Cashier Session", session_name)
	guest = (
		next((row.guest_name for row in order.guest_checks if row.pos_invoice == invoice.name), None)
		if order
		else None
	)
	return invoice, session, order, guest


@frappe.whitelist(methods=["POST"])
def receipt(order_name, invoice_name=None, lookup=0, return_name=None):
	if not cint(lookup):
		pos.require_pos_action("can_reprint_receipts")
	invoice, session, order, guest = invoice_context(
		order_name, invoice_name, return_name, lookup=bool(cint(lookup))
	)
	config = settings(invoice.pos_profile)
	if config.local_usb:
		return dict(local_usb=True) if cint(lookup) else None
	if cint(lookup):
		last = frappe.get_all(
			JOB,
			filters={"document_type": "POS Invoice", "document_name": invoice.name},
			order_by="creation desc",
			pluck="name",
			limit=1,
		)
		return dict(
			printer=config.rms_receipt_printer, job=job_status(status_row(last[0])) if last else None
		)
	if not config.rms_receipt_printer:
		return None
	return job_status(_original(invoice, session, config.rms_receipt_printer, order, guest))


@frappe.whitelist(methods=["POST"])
def print_copy(name, request_id):
	pos.require_pos_action("can_reprint_receipts")
	original = frappe.get_doc(JOB, name, for_update=True)
	_can_view(original)
	return queue_copy(original, request_id)


def queue_copy(original, request_id):
	if local_print.usb_device(original.print_device):
		frappe.throw(_("Open the source receipt on the USB workstation to print a copy."))
	if original.status in ACTIVE:
		return job_status(original)
	if original.delivery_phase == "Snapshot failed":
		frappe.throw(_("Retry the failed receipt to rebuild its content."))
	if original.copy_of:
		original = frappe.get_doc(JOB, original.copy_of, for_update=True)
	if not original.snapshot:
		frappe.throw(_("This historical job has no saved thermal content."))
	sequence = next_sequence()
	identifier = key("copy", original.name, str(uuid.UUID(request_id)))
	existing = frappe.db.get_value(JOB, {"idempotency_key": identifier}, "name", for_update=True)
	if existing:
		return job_status(frappe.get_doc(JOB, existing, for_update=True))
	session = frappe._dict(name=original.cashier_session, store=original.store)
	rows = json.loads(original.snapshot)
	if isinstance(rows, list):
		rows = [thermal.line("نسخة / COPY", "heading"), *rows]
	job = _new(
		original.document_type,
		original.document_name,
		session,
		original.print_device,
		identifier,
		rows,
		queue_sequence=sequence,
		copy_of=original.name,
		checkout_cart_key=original.checkout_cart_key,
		preparation_area=original.preparation_area,
		dot_width=original.dot_width,
	)
	return job_status(job)


@frappe.whitelist(methods=["POST"])
def queue_check(order_name, request_id, guest_check_name=None, table_service=0):
	doc = frappe.get_doc("POS Order", order_name, for_update=True)
	pos.assert_store_access(doc.store)
	pos.require_order_scope(doc)
	pos.require_pos_action("can_reprint_receipts")
	session = frappe.get_doc("Cashier Session", doc.cashier_session)
	config = settings(session.pos_profile)
	if config.local_usb or not config.rms_receipt_printer:
		return None
	sequence = next_sequence()
	identifier = key("check", doc.name, guest_check_name, str(uuid.UUID(request_id)))
	prior = frappe.db.get_value(JOB, {"idempotency_key": identifier}, "name", for_update=True)
	if prior:
		_can_view(frappe.get_doc(JOB, prior))
		return status(prior)
	# Reuse all check eligibility, split allocations, discounts and rounding rules.
	rows = pos._open_check(doc.name, guest_check_name, thermal_rows=True)
	if cint(table_service):
		doc.bill_requested_at = frappe.utils.now_datetime()
		doc.save(ignore_permissions=True)
	return job_status(
		_new(
			"POS Order",
			doc.name,
			session,
			config.rms_receipt_printer,
			identifier,
			rows,
			queue_sequence=sequence,
		)
	)


@frappe.whitelist(methods=["POST"])
def retry(name):
	pos.require_pos_action("can_reprint_receipts")
	job = frappe.get_doc(JOB, name, for_update=True)
	_can_view(job)
	job.retry()
	return job_status(job)


@frappe.whitelist()
def preview(name):
	job = frappe.get_doc(JOB, name)
	_can_view(job)
	if not job.snapshot:
		frappe.throw(_("No thermal preview is available for this historical job."))
	return job.bitmap or thermal.encode_bitmap(thermal.job_bitmap(job))
