import json

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import now_datetime
from rms import print_queue


class PrintDispatchJob(Document):
	def before_insert(self):
		self.status = "Queued"
		self.attempt_count = 0
		self.queued_at = self.queued_at or now_datetime()
		print_queue.freeze(self)

	def validate(self):
		previous = self.get_doc_before_save()
		if previous and not self.flags.queue_transition:
			for field in (
				"store",
				"print_device",
				"document_type",
				"document_name",
				"checkout_cart_key",
				"copy_of",
				"idempotency_key",
				"requested_by",
				"cashier_session",
				"usb_terminal",
				"endpoint_key",
				"destination",
				"destination_printer",
				"delivery_channel",
				"spool_job_id",
				"queue_sequence",
				"dot_width",
				"snapshot",
				"bitmap",
				"payload",
				"format_version",
				"status",
				"attempt_history",
				"attempt_count",
				"delivery_phase",
				"last_error",
				"next_attempt_at",
				"started_at",
				"queued_at",
				"completed_at",
				"printed_at",
			):
				if self.has_value_changed(field):
					frappe.throw(_("Print job content and delivery history are read-only."))
		if not self.idempotency_key:
			frappe.throw(_("Print Dispatch Job requires an Idempotency Key."))
		if not frappe.db.exists("Network Printer Settings", self.print_device):
			frappe.throw(_("Choose an existing receipt printer."))
		if self.preparation_area:
			area_store = frappe.db.get_value("Preparation Area", self.preparation_area, "store")
			if area_store != self.store:
				frappe.throw(_("Preparation Area must belong to the Print Job Store."))
		if self.document_type or self.document_name or not self.checkout_cart_key:
			if not self.document_type or not self.document_name:
				frappe.throw(_("Print Job needs a source document or checkout cart ID."))

	def after_insert(self):
		print_queue.wake_after_commit(self.endpoint_key)

	def retry(self):
		current = frappe.get_doc(self.doctype, self.name, for_update=True)
		if current.status not in ("Failed", "Cancelled"):
			frappe.throw(_("Only a failed or cancelled Print Job can be retried."))
		if not current.endpoint_key:
			print_queue.freeze(current)
		if current.delivery_phase == "Snapshot failed":
			from rms.receipt_format import snapshot

			invoice = frappe.get_doc(current.document_type, current.document_name)
			cashier = frappe.db.get_value("Cashier Session", current.cashier_session, "user")
			slip = snapshot(invoice, current.store, cashier)
			current.snapshot = frappe.as_json(slip)
			current.format_version = slip["format"]
			current.bitmap = None
		current.queue_sequence = print_queue.next_sequence()
		channel = frappe.db.get_value("Network Printer Settings", current.print_device, "rms_delivery_channel")
		if channel == "Workstation USB":
			frappe.throw(_("Open the source receipt on the USB workstation to request a new print."))
		if channel == "Browser print dialog" or current.endpoint_key.startswith("usb:"):
			previous_destination = json.loads(current.destination)
			current.usb_terminal = None
			# A definite failure can use the current printer configuration on explicit retry.
			print_queue.freeze(current)
			if channel == "Browser print dialog" and not current.usb_terminal:
				frappe.throw(_("Open the POS on the USB workstation and retry."))
			history = json.loads(current.attempt_history or "[]")
			history.append(dict(time=str(now_datetime()), status="Queued", phase="Retry requested",
				user=frappe.session.user, previous_destination=previous_destination))
			current.attempt_history = frappe.as_json(history)
		current.delivery_phase = None
		current.spool_job_id = 0
		current.status = "Queued"
		current.last_error = None
		current.next_attempt_at = None
		current.completed_at = None
		current.queued_at = now_datetime()
		current.flags.queue_transition = True
		current.save(ignore_permissions=True)
		self.update(current.as_dict())
		current.after_insert()


def on_doctype_update():
	frappe.db.add_index("Print Dispatch Job", ["endpoint_key", "queue_sequence"], "rms_printer_fifo")
	frappe.db.add_index("Print Dispatch Job", ["status", "endpoint_key", "queue_sequence"], "rms_active_fifo")
	frappe.db.add_index("Print Dispatch Job", ["document_type", "document_name"], "rms_print_source")
