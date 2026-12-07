import frappe

from rms.print_queue import JOB, SUBMITTED


def execute():
	jobs = frappe.qb.DocType(JOB)
	frappe.qb.update(jobs).set(jobs.status, SUBMITTED).where(jobs.status == "Sent to printer").run()
