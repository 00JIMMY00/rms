"""Durable outbox. A connection-scoped MariaDB lock serializes each printer across commits."""

import hashlib
import json
import time

import frappe
from frappe.utils import get_datetime, now_datetime

from rms import thermal

JOB = "Print Dispatch Job"
ACTIVE = ("Queued", "Printing")


def key(*parts):
	return hashlib.sha256(json.dumps(parts, default=str, ensure_ascii=False).encode()).hexdigest()


def next_sequence():
	# UPSERT also handles two first-ever requests on a newly installed site.
	frappe.db.sql("""insert into `tabSeries` (name, current) values ('rms-thermal-sequence', 1)
		on duplicate key update current = current + 1""")
	return frappe.db.sql("select current from `tabSeries` where name='rms-thermal-sequence' for update")[0][0]


def cups_destination(settings):
	return dict(print_method="System Queue", queue_name=settings.printer_name,
		server=settings.server_ip, port=int(settings.port or 631))


def freeze(job):
	settings = frappe.get_doc("Network Printer Settings", job.print_device)
	if not job.cashier_session:
		order = None
		if job.document_type == "Kitchen Ticket":
			order = frappe.db.get_value("Kitchen Ticket", job.document_name, "pos_order")
		elif job.document_type == "POS Order":
			order = job.document_name
		if order:
			job.cashier_session = frappe.db.get_value("POS Order", order, "cashier_session")
	channel = settings.get("rms_delivery_channel")
	if channel == "Workstation USB":
		# Old clients or custom integrations can still insert a dispatch record.
		# Keep the record visible without allowing a legacy worker to send it.
		job.status = "Failed"
		job.delivery_phase = "Legacy USB dispatch retired"
		job.last_error = "Open the source receipt on the workstation to print locally."
		job.completed_at = now_datetime()
		target = dict(print_method=channel)
	elif channel == "Browser print dialog":
		from rms.api.usb_print import terminal

		job.usb_terminal = terminal()
		target = dict(print_method=channel)
		if not job.usb_terminal:
			job.status = "Failed"
			job.delivery_phase = "Workstation unavailable"
			job.last_error = "Open the POS on the computer connected to the USB printer and retry."
			job.completed_at = now_datetime()
	else:
		target = cups_destination(settings)
	job.destination = json.dumps(target)
	job.endpoint_key = "usb:" + (job.usb_terminal or "unassigned") if channel in ("Browser print dialog", "Workstation USB") else key(target)
	job.queue_sequence = job.queue_sequence or next_sequence()
	job.requested_by = job.requested_by or frappe.session.user
	job.dot_width = job.dot_width or int(settings.get("rms_dot_width") or 512)
	job.format_version = job.format_version or "RMS thermal v1"
	if not job.snapshot:
		job.snapshot = frappe.as_json(thermal.kitchen_lines(job))


def wake(endpoint):
	if endpoint.startswith("usb:"):
		return
	try:
		frappe.enqueue("rms.print_queue.drain", queue="rms_print", endpoint=endpoint)
	except Exception:
		frappe.logger("rms_print").exception("Print wake-up failed; recovery will resume %s", endpoint)


def recover():
	from rms.api.usb_print import expire_jobs

	expire_jobs()
	for row in frappe.get_all(
		JOB, filters={"status": ["in", ACTIVE], "usb_terminal": ["is", "not set"]}, fields=["endpoint_key"], group_by="endpoint_key"
	):
		if row.endpoint_key:
			wake(row.endpoint_key)
		else:
			for name in frappe.get_all(
				JOB, filters={"endpoint_key": ["is", "not set"], "status": ["in", ACTIVE]}, pluck="name"
			):
				adopt_legacy(name)


def adopt_legacy(name):
	job = frappe.get_doc(JOB, name, for_update=True)
	if job.endpoint_key or job.status not in ACTIVE:
		return
	if job.status == "Printing":
		frappe.db.set_value(
			JOB,
			name,
			{
				"status": "Check printer",
				"last_error": "Legacy dispatch was interrupted. Check the paper before making a copy.",
			},
		)
	else:
		freeze(job)
		job.flags.queue_transition = True
		job.save(ignore_permissions=True)
		frappe.db.after_commit.add(lambda: wake(job.endpoint_key))
	frappe.db.commit()


def record(job, status, phase, error=None, next_attempt=None):
	now = now_datetime()
	log = json.loads(job.attempt_history or "[]")
	log.append(dict(time=str(now), attempt=job.attempt_count, phase=phase, status=status, reason=error))
	values = dict(
		status=status,
		attempt_history=json.dumps(log, ensure_ascii=False),
		delivery_phase=phase,
		attempt_count=job.attempt_count,
		started_at=job.started_at,
		last_error=error,
		next_attempt_at=next_attempt,
		completed_at=None if status in ACTIVE else now,
	)
	frappe.db.set_value(JOB, job.name, values)
	job.update(values)
	frappe.db.commit()


def deliver(job):
	from rms.api.printing import print_cups, render_ticket

	device = frappe._dict(json.loads(job.destination))
	if job.status == "Printing" and job.delivery_phase == "Sending":
		record(
			job,
			"Check printer",
			"Interrupted",
			"The worker stopped during delivery. Check the paper before printing a copy.",
		)
		return
	job.attempt_count += 1
	job.started_at = now_datetime()
	record(job, "Printing", "Preparing")
	try:
		if device.print_method != "System Queue" or not device.queue_name:
			raise ValueError("Select a CUPS queue in Network Printer Settings.")
		if job.format_version:
			if not job.bitmap:
				job.bitmap = thermal.encode_bitmap(thermal.job_bitmap(job))
				frappe.db.set_value(JOB, job.name, "bitmap", job.bitmap)
			data = thermal.commands(thermal.decode_bitmap(job.bitmap))
		else:
			data = render_ticket(job)
		print_cups(
			device.queue_name, data, title=job.name, server=device.server, port=device.port,
			before_send=lambda: record(job, "Printing", "Sending"),
		)
	except Exception as exc:
		frappe.db.rollback()
		uncertain = job.delivery_phase == "Sending"
		reason = (
			f"Delivery interrupted: {exc}. Check paper before printing a copy."
			if uncertain
			else f"Could not prepare print: {exc}"
		)
		record(
			job,
			"Check printer" if uncertain else "Failed",
			"Interrupted" if uncertain else "Preparation failed",
			reason,
		)
		return
	record(job, "Sent to printer", "Sent")


def drain(endpoint):
	if endpoint.startswith("usb:"):
		return
	# Unlike a TTL lease, this lock cannot expire while the worker is sending bytes.
	if not frappe.db.sql("select get_lock(%s, 0)", (endpoint,))[0][0]:
		return
	try:
		frappe.db.commit()  # Read a fresh snapshot after taking the endpoint lock.
		deadline = time.monotonic() + 90
		while time.monotonic() < deadline:
			rows = frappe.db.sql(
				"""select name from `tabPrint Dispatch Job`
				where endpoint_key=%s and status in ('Queued','Printing')
				order by queue_sequence limit 1""",
				(endpoint,),
			)
			if not rows:
				return
			job = frappe.get_doc(JOB, rows[0][0])
			if job.next_attempt_at and get_datetime(job.next_attempt_at) > now_datetime():
				return
			deliver(job)
		frappe.db.after_commit.add(lambda: wake(endpoint))
	finally:
		frappe.db.sql("select release_lock(%s)", (endpoint,))
