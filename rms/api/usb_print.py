"""Dispatch for explicitly configured browser print dialogs."""

import re
from datetime import timedelta

import frappe
from frappe import _
from frappe.utils import cint, get_datetime, now_datetime

from rms import print_queue, thermal
from rms.api import pos

JOB = print_queue.JOB
PREPARING = "Preparing on workstation"
SENDING = "Submitting to local spooler"
TIMEOUT = timedelta(minutes=5)


def terminal():
	request = getattr(frappe.local, "request", None)
	token = request.cookies.get("rms_usb_workstation", "") if request else ""
	if re.fullmatch(r"[a-f0-9]{32}", token):
		return print_queue.key("usb-workstation", frappe.session.user, token)


def _expire(job):
	now = now_datetime()
	if job.status == "Queued" and get_datetime(job.queued_at) + TIMEOUT < now:
		print_queue.record(
			job,
			"Failed",
			"Workstation unavailable",
			"The POS did not collect the USB slip in five minutes. Open it on the printer computer and retry.",
		)
	elif job.status == "Printing" and job.next_attempt_at and get_datetime(job.next_attempt_at) < now:
		if job.delivery_phase == SENDING:
			print_queue.record(
				job,
				"Check printer",
				"Workstation disconnected",
				"The workstation stopped reporting during submission. Inspect the paper and local print queue before making a copy.",
			)
		else:
			print_queue.record(
				job,
				"Failed",
				"Workstation disconnected",
				"The POS closed or timed out before submitting the USB slip. Reopen it and retry.",
			)


def expire_jobs():
	for row in frappe.get_all(
		JOB,
		filters={
			"usb_terminal": ["is", "set"],
			"status": ["in", print_queue.ACTIVE],
			"queued_at": ["<", now_datetime() - TIMEOUT],
		},
		pluck="name",
	):
		_expire(frappe.get_doc(JOB, row, for_update=True))
		frappe.db.commit()


@frappe.whitelist(methods=["POST"])
def claim(browser_print=0):
	workstation = terminal()
	if not workstation:
		return
	# All tabs of a browser see the same head, then serialize on its row lock.
	name = frappe.db.get_value(
		JOB,
		{"usb_terminal": workstation, "status": ["in", print_queue.ACTIVE]},
		"name",
		order_by="queue_sequence asc",
	)
	if not name:
		return
	job = frappe.get_doc(JOB, name, for_update=True)
	if job.usb_terminal != workstation:
		return
	_expire(job)
	if job.status != "Queued":
		return
	browser = frappe.parse_json(job.destination or "{}").get("print_method") == "Browser print dialog"
	if not browser or not cint(browser_print):
		return
	pos.assert_store_access(job.store)
	job.attempt_count += 1
	job.started_at = now_datetime()
	try:
		if not job.bitmap:
			job.bitmap = thermal.encode_bitmap(thermal.job_bitmap(job))
			frappe.db.set_value(JOB, job.name, "bitmap", job.bitmap)
		payload = dict(bitmap=job.bitmap, width_mm=job.dot_width / 8)
	except Exception as exc:
		print_queue.record(job, "Failed", "Rendering failed", f"Could not render USB slip: {exc}")
		return
	print_queue.record(job, "Printing", PREPARING, next_attempt=now_datetime() + TIMEOUT)
	return dict(
		name=job.name,
		printer=job.print_device,
		attempt=job.attempt_count,
		**payload,
	)


@frappe.whitelist(methods=["POST"])
def update(name, attempt, event, detail=""):
	job = frappe.get_doc(JOB, name, for_update=True)
	if not job.usb_terminal or job.usb_terminal != terminal():
		frappe.throw(_("This USB slip belongs to another workstation or cashier."), frappe.PermissionError)
	pos.assert_store_access(job.store)
	_expire(job)
	if job.status != "Printing" or job.attempt_count != cint(attempt):
		frappe.throw(_("This USB print attempt has ended. Inspect the print queue."))
	detail = str(detail or "")[:240]
	if frappe.parse_json(job.destination or "{}").get("print_method") != "Browser print dialog":
		frappe.throw(_("Open the source receipt on the USB workstation to print locally."))
	if event == "sending" and job.delivery_phase == PREPARING and detail:
		destination = frappe.parse_json(job.destination)
		destination["queue_name"] = detail
		frappe.db.set_value(JOB, name, "destination", frappe.as_json(destination))
		print_queue.record(job, "Printing", SENDING, next_attempt=now_datetime() + TIMEOUT)
	elif event == "dialog" and job.delivery_phase == SENDING:
		print_queue.record(job, "Print dialog requested", "Browser print requested")
	elif event == "error" and job.delivery_phase == PREPARING:
		print_queue.record(
			job, "Failed", "Local setup failed", detail or "Could not prepare local USB printing."
		)
	elif event == "error" and job.delivery_phase == SENDING:
		print_queue.record(
			job,
			"Check printer",
			"Local submission interrupted",
			f"{detail}. Inspect paper and the local queue before printing a copy.",
		)
	else:
		frappe.throw(_("Invalid USB print transition."))
