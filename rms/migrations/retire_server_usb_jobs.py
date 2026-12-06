"""Set aside pre-upgrade USB jobs so two dispatchers cannot replay them."""

import frappe

from rms import print_queue


def execute():
	for job_name in frappe.get_all(
		print_queue.JOB,
		filters={"usb_terminal": ["is", "set"], "status": ["in", print_queue.ACTIVE]},
		pluck="name",
	):
		job = frappe.get_doc(print_queue.JOB, job_name, for_update=True)
		if frappe.parse_json(job.destination or "{}").get("print_method") != "Workstation USB":
			continue
		uncertain = job.status == "Printing"
		print_queue.record(
			job,
			"Check printer" if uncertain else "Failed",
			"Legacy USB dispatch retired",
			"Inspect the paper before printing a copy from the source receipt on the workstation."
			if uncertain
			else "Open the source receipt on the workstation to print locally.",
		)
