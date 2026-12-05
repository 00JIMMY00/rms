"""Move existing RMS printer links to Frappe CUPS settings before retiring Print Device."""
import json

import frappe

from rms.print_queue import cups_destination, key


def execute():
	if not frappe.db.exists("DocType", "Print Device"):
		return
	from rms.api.retail_inventory import install_fields
	install_fields()
	devices = frappe.db.sql("select * from `tabPrint Device`", as_dict=True)
	settings = {row.name: row for row in frappe.get_all("Network Printer Settings",
		fields=["name", "printer_name", "server_ip", "port"])}
	mapping = dict(frappe.conf.get("rms_printer_migration_map") or {})
	for d in devices:
		if d.name in mapping:
			continue
		if d.network_printer_settings in settings:
			mapping[d.name] = d.network_printer_settings
		elif d.queue_name:
			matches = [s.name for s in settings.values() if s.printer_name == d.queue_name]
			if len(matches) == 1:
				mapping[d.name] = matches[0]
	# Some installations kept both direct and queued records for the same LAN printer.
	for d in devices:
		if d.name not in mapping and d.host:
			matches = {mapping[s.name] for s in devices if s.name in mapping
				and s.host == d.host and s.port == d.port}
			if len(matches) == 1:
				mapping[d.name] = matches.pop()

	links = [("POS Profile", "rms_receipt_printer"), ("POS User", "default_printer"),
		("Preparation Area", "print_device"), ("Print Dispatch Job", "print_device")]
	for dt, field in links:
		values = frappe.db.sql(f"select distinct `{field}` from `tab{dt}` where coalesce(`{field}`, '') != ''")
		for (value,) in values:
			if mapping.get(value, value) not in settings:
				frappe.throw(f"Create Network Printer Settings for {value} and map its old name in rms_printer_migration_map before migrating.")
	if any(value not in settings for value in mapping.values()):
		frappe.throw("All rms_printer_migration_map targets must exist in Network Printer Settings.")

	for d in devices:
		if d.name in mapping and str(d.dot_width) == "576":
			frappe.db.set_value("Network Printer Settings", mapping[d.name], "rms_dot_width", "576")
	if mapping:
		# A single CASE per column prevents cascading replacements when names overlap.
		cases = " ".join("when %s then %s" for _ in mapping)
		args = tuple(part for pair in mapping.items() for part in pair)
		for dt, field in links:
			frappe.db.sql(f"update `tab{dt}` set `{field}` = case `{field}` {cases} else `{field}` end where `{field}` in %s",
				(*args, tuple(mapping)))
	# Older test slips used arbitrary labels as their source name; the tested printer is authoritative.
	frappe.db.sql("""update `tabPrint Dispatch Job` set document_name=print_device,
		document_type='Network Printer Settings' where document_type='Print Device'""")
	for job in frappe.get_all("Print Dispatch Job", filters={"status": ["in", ["Queued", "Printing", "Failed", "Cancelled"]]},
		fields=["name", "print_device", "destination", "endpoint_key"]):
		old = json.loads(job.destination or "{}")
		if job.endpoint_key and (old.get("print_method") != "System Queue" or not old.get("server")):
			target = cups_destination(settings[job.print_device])
			frappe.db.set_value("Print Dispatch Job", job.name, {"destination": json.dumps(target),
				"endpoint_key": key(target)}, update_modified=False)
	frappe.delete_doc("DocType", "Print Device", force=True, ignore_permissions=True)
