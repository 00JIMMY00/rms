"""Durable outbox. A connection-scoped MariaDB lock serializes each printer across commits."""

import hashlib
import json
import re
import time
from datetime import timedelta

import frappe
from frappe.utils import get_datetime, now_datetime

from rms import thermal

JOB = "Print Dispatch Job"
ACTIVE = ("Queued", "Printing")
SUBMITTED = "Submitted"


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


def destination_details(target):
	method = target.get("print_method")
	queue = target.get("queue_name")
	if method == "System Queue":
		method = "Server CUPS"
	elif method == "Network Socket" and not queue and target.get("host"):
		host = target["host"]
		port = target.get("port")
		queue = f"{host}:{port}" if port else host
	elif method == "Browser print dialog":
		queue = None  # The browser never returns the chosen printer.
	return dict(delivery_channel=method, destination_printer=queue)


def historical_spool_id(phase):
	match = re.fullmatch(r"Accepted by CUPS \(job (\d+)\)", phase or "")
	return int(match[1]) if match else 0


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
	job.update(destination_details(target))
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


def wake_after_commit(endpoint):
	if endpoint.startswith("usb:"):
		return
	# A kitchen order can enqueue several tickets for the same endpoint in
	# one transaction. A single drain picks all of them up in sequence.
	pending = frappe.flags.setdefault("rms_print_wake_endpoints", set())
	if endpoint in pending:
		return
	pending.add(endpoint)

	def dispatch():
		pending.discard(endpoint)
		wake(endpoint)

	frappe.db.after_commit.add(dispatch)
	frappe.db.after_rollback.add(lambda: pending.discard(endpoint))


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
		wake_after_commit(job.endpoint_key)
	frappe.db.commit()


def record(job, status, phase, error=None, next_attempt=None, spool_job_id=None):
	now = now_datetime()
	log = json.loads(job.attempt_history or "[]")
	log.append(dict(time=str(now), attempt=job.attempt_count, phase=phase, status=status, reason=error))
	if spool_job_id is not None:
		log[-1]["spool_job_id"] = spool_job_id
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
	if spool_job_id is not None:
		values["spool_job_id"] = spool_job_id
	frappe.db.set_value(JOB, job.name, values)
	job.update(values)
	frappe.db.commit()


def deliver(job):
	from rms.api.printing import CupsConnectionError, print_cups, render_ticket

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
		device = frappe._dict(json.loads(job.destination))
		if device.print_method != "System Queue" or not device.queue_name:
			raise ValueError("Select a CUPS queue in Network Printer Settings.")
		if job.format_version:
			if job.bitmap:
				image = thermal.decode_bitmap(job.bitmap)
			else:
				image = thermal.job_bitmap(job)
				job.bitmap = thermal.encode_bitmap(image)
				frappe.db.set_value(JOB, job.name, "bitmap", job.bitmap)
			data = thermal.commands(image)
		else:
			data = render_ticket(job)
		spool_id = print_cups(
			device.queue_name, data, title=job.name, server=device.server, port=device.port,
			before_send=lambda: record(job, "Printing", "Sending"),
		)
	except CupsConnectionError as exc:
		# No submission has started. Keep the frozen bitmap and let recovery
		# retry the FIFO head without holding a worker during a spooler outage.
		if job.attempt_count < 3:
			record(
				job, "Queued", "Waiting for CUPS", str(exc),
				next_attempt=now_datetime() + timedelta(minutes=job.attempt_count),
			)
		else:
			record(job, "Failed", "CUPS unavailable", str(exc))
		return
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
	record(job, SUBMITTED, f"Accepted by CUPS (job {spool_id})", spool_job_id=spool_id)


def _first_pending(endpoint):
	# Each inner query reads the first entry in one active status range.
	# The final sort compares at most two rows, regardless of print history.
	rows = frappe.db.sql(
		"""select name from (
			(select name, queue_sequence from `tabPrint Dispatch Job`
			 where endpoint_key=%s and status='Queued' order by queue_sequence limit 1)
			union all
			(select name, queue_sequence from `tabPrint Dispatch Job`
			 where endpoint_key=%s and status='Printing' order by queue_sequence limit 1)
		) pending order by queue_sequence limit 1""",
		(endpoint, endpoint),
	)
	return rows[0][0] if rows else None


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
			name = _first_pending(endpoint)
			if not name:
				break
			job = frappe.get_doc(JOB, name, for_update=True)
			if job.status not in ACTIVE:
				frappe.db.commit()
				continue
			if job.next_attempt_at and get_datetime(job.next_attempt_at) > now_datetime():
				return
			deliver(job)
	finally:
		frappe.db.sql("select release_lock(%s)", (endpoint,))
	# A concurrent wake can see our lock and exit just after our last empty
	# read. Check a fresh snapshot after unlocking to hand off any such job.
	frappe.db.commit()
	if _first_pending(endpoint):
		wake(endpoint)
