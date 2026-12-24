"""Move POS Printer Links into the Store's device table before retiring the DocType."""

import frappe

OLD_PARENT, OLD_CHILD = "POS Printer Links", "POS Printer Link"


def execute():
	if frappe.db.table_exists(OLD_CHILD):
		rows = frappe.db.sql(
			f"select register_id, printer from `tab{OLD_CHILD}` where parent=%s order by idx", OLD_PARENT, as_dict=True
		)
		stores = frappe.get_all("Store", pluck="name")
		if rows and len(stores) != 1:
			# The old links never named a Store, so only the administrator can place them.
			print(f"Add these links under POS Configuration on the right Store: {[tuple(r.values()) for r in rows]}")
		elif rows:
			move(rows, stores[0])
	for name in (OLD_PARENT, OLD_CHILD):
		frappe.delete_doc_if_exists("DocType", name, force=1)


def move(rows, store):
	"""Insert rows directly: a drawer is chosen later, and the link must keep printing until then."""
	existing = set(frappe.get_all("Store POS Device", pluck="register_id"))
	idx = frappe.db.count("Store POS Device", {"parent": store, "parenttype": "Store"})
	for row in rows:
		if row.register_id in existing:
			continue
		idx += 1
		frappe.get_doc(
			{
				"doctype": "Store POS Device",
				"parent": store,
				"parenttype": "Store",
				"parentfield": "pos_devices",
				"idx": idx,
				"device_name": row.register_id,
				"register_id": row.register_id,
				"printer": row.printer,
				"enabled": 1,
			}
		).db_insert()
	frappe.clear_document_cache("Store", store)
