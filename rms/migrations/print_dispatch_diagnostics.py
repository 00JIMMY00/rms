import json

import frappe

from rms.print_queue import JOB, destination_details, historical_spool_id


def execute():
	last = ""
	while rows := frappe.get_all(
		JOB,
		filters={"name": [">", last]},
		fields=["name", "destination", "delivery_phase", "delivery_channel", "destination_printer", "spool_job_id"],
		order_by="name asc",
		limit_page_length=500,
	):
		for row in rows:
			try:
				target = json.loads(row.destination or "{}")
			except (TypeError, ValueError):
				target = {}
			values = destination_details(target) if isinstance(target, dict) else {}
			values["spool_job_id"] = historical_spool_id(row.delivery_phase)
			missing = {field: value for field, value in values.items() if value and not row.get(field)}
			if missing:
				frappe.db.set_value(JOB, row.name, missing, update_modified=False)
		last = rows[-1].name
