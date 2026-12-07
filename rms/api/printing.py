import json
import time
from tempfile import NamedTemporaryFile

import frappe
from frappe import _
from frappe.utils import now_datetime


PRINT_JOB_FIELDS = [
	"name", "store", "preparation_area", "print_device", "status", "document_type",
	"document_name", "attempt_count", "last_error", "queued_at", "printed_at", "next_attempt_at", "format_version",
	"destination_printer", "delivery_channel", "delivery_phase", "spool_job_id",
]
PRINT_JOB_STATUSES = {"Queued", "Printing", "Printed", "Failed", "Cancelled", "Ignored", "Check printer", "Submitted", "Sent to printer", "Print dialog requested"}


def _require_print_manager():
	user = frappe.session.user
	roles = set(frappe.get_roles(user))
	if user == "Guest" or not roles & {"POS Manager", "System Manager"}:
		frappe.throw(_("Only POS Managers can manage print jobs."), frappe.PermissionError)
	return user, roles


def _user_has_store_access(user, store):
	from rms.api.pos import _user_has_store_access as has_store_access
	return has_store_access(user, store)


def get_print_dispatch_job_permission_query(user=None):
	user = user or frappe.session.user
	roles = set(frappe.get_roles(user))
	if user == "Administrator" or "System Manager" in roles:
		return ""
	if "POS Manager" not in roles:
		return "1 = 0"
	pos_user = frappe.db.get_value("POS User", {"user": user, "enabled": 1}, "name")
	user_sql = frappe.db.escape(user)
	if pos_user:
		return (
			"`tabPrint Dispatch Job`.store in (select pus.store from `tabPOS User Store` pus "
			"inner join `tabPOS User` pu on pu.name = pus.parent "
			f"where pus.parenttype = 'POS User' and pu.user = {user_sql} and pu.enabled = 1)"
		)
	return (
		"(`tabPrint Dispatch Job`.store in (select sua.parent from `tabStore User Assignment` sua "
		f"where sua.user = {user_sql} and sua.enabled = 1) "
		"or not exists (select 1 from `tabStore User Assignment` sua2 "
		"where sua2.parent = `tabPrint Dispatch Job`.store and sua2.enabled = 1))"
	)


def has_print_dispatch_job_permission(doc, user=None, permission_type=None, ptype=None):
	permission_type = ptype or permission_type
	user = user or frappe.session.user
	roles = set(frappe.get_roles(user))
	if user == "Administrator" or "System Manager" in roles:
		return True
	return bool(
		"POS Manager" in roles
		and permission_type == "read"
		and _user_has_store_access(user, doc.store)
	)


@frappe.whitelist()
def get_print_dispatch_jobs(store=None, status=None):
	user, roles = _require_print_manager()
	if store and user != "Administrator" and "System Manager" not in roles and not _user_has_store_access(user, store):
		frappe.throw(_("You do not have access to this Store."), frappe.PermissionError)
	if status and status not in PRINT_JOB_STATUSES:
		frappe.throw(_("Invalid print job status."))
	filters = {}
	if store:
		filters["store"] = store
	if status:
		filters["status"] = ["in", ["Submitted", "Sent to printer"]] if status in ("Submitted", "Sent to printer") else status
	return frappe.get_list(
		"Print Dispatch Job", filters=filters, fields=PRINT_JOB_FIELDS,
		order_by="modified desc", limit_page_length=100,
	)


@frappe.whitelist()
def retry_print_job(print_job_name):
	user, roles = _require_print_manager()
	job = frappe.get_doc("Print Dispatch Job", print_job_name)
	if user != "Administrator" and "System Manager" not in roles and not _user_has_store_access(user, job.store):
		frappe.throw(_("You do not have access to this Store."), frappe.PermissionError)
	job.retry()
	return {"name": job.name, "status": job.status, "attempt_count": job.attempt_count,
		"workstation_usb": bool(job.usb_terminal and frappe.parse_json(job.destination or "{}").get("print_method") == "Browser print dialog")}


def _job_for_dispatch_action(name):
	user, roles = _require_print_manager()
	job = frappe.get_doc("Print Dispatch Job", name, for_update=True)
	if user != "Administrator" and "System Manager" not in roles and not _user_has_store_access(user, job.store):
		frappe.throw(_("You do not have access to this Store."), frappe.PermissionError)
	if job.status == "Printing":
		frappe.throw(_("This job is being submitted. Refresh its status before taking action."))
	return job


def _close_dispatch(job, status, phase):
	now = now_datetime()
	history = json.loads(job.attempt_history or "[]")
	history.append(dict(time=str(now), attempt=job.attempt_count, status=status, phase=phase,
		user=frappe.session.user, spool_job_id=job.spool_job_id))
	frappe.db.set_value(job.doctype, job.name, dict(
		status=status, delivery_phase=phase, attempt_history=frappe.as_json(history),
		completed_at=job.completed_at or now, next_attempt_at=None,
	))
	if job.endpoint_key:
		from rms.print_queue import wake_after_commit

		wake_after_commit(job.endpoint_key)


@frappe.whitelist(methods=["POST"])
def reprint_job(name, request_id):
	from rms.api import print_spooler, thermal_print

	job = _job_for_dispatch_action(name)
	if job.status == "Queued":
		return thermal_print.job_status(job)
	if job.status == "Cancelled" and (job.delivery_phase or "").startswith("Replaced by "):
		replacement = job.delivery_phase.removeprefix("Replaced by ")
		return thermal_print.job_status(thermal_print.status_row(replacement))
	if job.delivery_phase == "Snapshot failed" and job.status == "Failed":
		job.retry()
		return thermal_print.job_status(job)
	# Stage the replacement in this transaction. The worker only sees it after
	# the original is resolved and the request commits.
	replacement = thermal_print.queue_copy(job, request_id)
	if print_spooler.cancel_pending_job(job):
		_close_dispatch(job, "Cancelled", "Replaced by " + replacement["name"])
	return replacement


@frappe.whitelist(methods=["POST"])
def ignore_job(name):
	from rms.api import print_spooler

	job = _job_for_dispatch_action(name)
	if job.status != "Ignored":
		print_spooler.cancel_pending_job(job)
		_close_dispatch(job, "Ignored", "Ignored by operator")
	return {"name": job.name, "status": "Ignored"}


def process_print_job(print_job_name):
	# RQ jobs enqueued before the upgrade still call this entry point.
	from rms.print_queue import adopt_legacy, wake
	adopt_legacy(print_job_name)
	endpoint = frappe.db.get_value("Print Dispatch Job", print_job_name, "endpoint_key")
	if endpoint:
		wake(endpoint)


def render_ticket(job):
	if job.document_type != "Kitchen Ticket":
		try:
			data = json.loads(job.payload or "{}")
			return f"RMS PRINT JOB\n{data}\n".encode("utf-8")
		except Exception:
			return (job.payload or "").encode("utf-8")
	if (job.payload or "").startswith("CANCEL "):
		ticket = frappe.get_doc("Kitchen Ticket", job.document_name)
		order = frappe.get_doc("POS Order", ticket.pos_order)
		store = frappe.db.get_value("Store", job.store, "title") or job.store
		area = frappe.db.get_value("Preparation Area", job.preparation_area, "title") or job.preparation_area
		order_context = f"{order.order_type} · {order.dining_table}" if order.dining_table else order.order_type
		return "\n".join(["\x1b@", "\x1ba\x01", store, area, f"Order {order.name}", order_context,
			"*** ITEM CANCELLATION ***",
			job.payload, "\x1ba\x00", "\n\n\x1dV\x00"]).encode("utf-8")

	ticket = frappe.get_doc("Kitchen Ticket", job.document_name)
	order = frappe.get_doc("POS Order", ticket.pos_order)
	store = frappe.db.get_value("Store", ticket.store, "title") or ticket.store
	area = frappe.db.get_value("Preparation Area", ticket.preparation_area, "title") or ticket.preparation_area
	lines = ["\x1b@", "\x1ba\x01", store, area, f"Ticket {ticket.name}", f"Order {order.name}", "\x1ba\x00", "-" * 32]
	if ticket.status == "Cancelled":
		lines.insert(4, "*** CANCELLED ***")
	for row in ticket.items:
		name = frappe.db.get_value("Selling Product", row.selling_product, "title") or row.selling_product
		lines.append(f"{row.qty:g} x {name}")
		if row.modifier_summary:
			lines.extend(f"  + {value}" for value in row.modifier_summary.splitlines())
		if row.notes:
			lines.append(f"  {row.notes}")
	lines.extend(["-" * 32, "\n\n\x1dV\x00"])
	return "\n".join(lines).encode("utf-8")


class CupsConnectionError(ConnectionError):
	"""The spooler connection failed before a job was submitted."""


def print_cups(queue_name, payload, title="RMS print job", before_send=None, server=None, port=None):
	try:
		import cups
	except ImportError as exc:
		raise RuntimeError("System Queue printing requires pycups in the bench Python environment.") from exc

	address = {"host": server, "port": int(port or 631)} if server else {}
	for attempt in range(2):
		try:
			connection = cups.Connection(**address)
			break
		except (OSError, RuntimeError) as exc:
			if attempt:
				raise CupsConnectionError(f"Cannot connect to CUPS for queue {queue_name}: {exc}") from exc
			time.sleep(0.25)

	# ESC/POS includes the rendered image and cut command. CUPS must pass those bytes through.
	options = {"raw": ""} if payload.startswith(b"\x1b@") else {}
	with NamedTemporaryFile(prefix="rms-print-") as spool:
		spool.write(payload)
		spool.flush()
		if before_send is not None:
			before_send()
		return connection.printFile(queue_name, spool.name, title, options)
