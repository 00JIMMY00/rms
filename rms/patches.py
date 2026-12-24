import frappe


def backfill_pos_order_item_confirmation_from_kitchen_tickets():
	"""Backfill line confirmation once, using the kitchen ticket as evidence."""
	if not frappe.db.has_column("POS Order Item", "sent_to_kitchen"):
		return
	if not frappe.db.table_exists("Kitchen Ticket Item"):
		return

	frappe.db.sql("""
		UPDATE `tabPOS Order Item` poi
		SET sent_to_kitchen = EXISTS (
			SELECT 1
			FROM `tabKitchen Ticket Item` kti
			WHERE kti.pos_order_item = poi.name
		)
		WHERE poi.parenttype = 'POS Order'
	""")


def enable_negative_stock_by_default():
	"""Enable per-item negative stock and make it the default for new items."""
	if frappe.db.has_column("Item", "allow_negative_stock"):
		frappe.db.sql("UPDATE `tabItem` SET allow_negative_stock = 1")
	if frappe.db.has_column("Selling Product", "allow_negative_stock"):
		frappe.db.sql("UPDATE `tabSelling Product` SET allow_negative_stock = 1")

	from frappe.custom.doctype.property_setter.property_setter import make_property_setter

	filters = {
		"doc_type": "Item",
		"doctype_or_field": "DocField",
		"field_name": "allow_negative_stock",
		"property": "default",
	}
	setter_name = frappe.db.get_value("Property Setter", filters, "name")
	if setter_name:
		frappe.db.set_value("Property Setter", setter_name, {"value": "1", "property_type": "Text"}, update_modified=False)
	else:
		make_property_setter("Item", "allow_negative_stock", "default", "1", "Text")

	frappe.clear_cache(doctype="Item")
	frappe.clear_cache(doctype="Selling Product")


def initialize_pos_operation_permissions():
	"""Preserve direct manager actions once; later checkbox changes stay authoritative."""
	for row in frappe.get_all('POS User',fields=['name','user']):
		manager=bool(set(frappe.get_roles(row.user)) & {'POS Manager','System Manager'})
		frappe.db.set_value('POS User',row.name,dict(can_void_items=int(manager),can_void_waste=int(manager),can_return_waste=int(manager)),update_modified=False)


def migrate_product_modifier_limits():
	"""Freeze legacy effective limits on product rows before retiring shared editing."""
	from rms.rms.doctype.selling_product_modifier_group.selling_product_modifier_group import (
		get_maximum_selections,
		get_minimum_selections,
	)

	rows = frappe.get_all(
		"Selling Product Modifier Group", fields=["name", "modifier_group", "selection_requirement"]
	)
	groups = {
		group.name: group
		for group in frappe.get_all(
			"Modifier Group", fields=["name", "min_selections", "max_selections", "allow_multiple_selections"]
		)
	}
	# Child-table schema only: no parent role permission declarations are reimported.
	frappe.reload_doc("rms", "doctype", "selling_product_modifier_group", force=True)
	for row in rows:
		group = groups.get(row.modifier_group, frappe._dict())
		frappe.db.set_value(
			"Selling Product Modifier Group", row.name,
			{
				"min_selections": get_minimum_selections(row, group.get("min_selections") or 0),
				"max_selections": get_maximum_selections(group),
			},
			update_modified=False,
		)
	for doctype in ("Selling Product Modifier Group", "Selling Product"):
		frappe.db.set_value("DocType", doctype, "modified", frappe.utils.now_datetime(), update_modified=False)
		frappe.clear_cache(doctype=doctype)


def restore_retail_invoice_line_links():
	"""Recover missing return provenance only for uniquely matching original sale lines."""
	from rms.setup import ensure_pos_invoice_links

	ensure_pos_invoice_links()
	rows = frappe.db.sql("""
		select i.name as invoice_line, min(l.name) as order_line
		from `tabPOS Order` o
		join `tabPOS Invoice` v on v.name=o.pos_invoice and v.customer=o.customer
		join `tabPOS Invoice Item` i on i.parent=v.name
		join `tabPOS Order Item` l on l.parent=o.name and l.item=i.item_code
			and l.uom=i.uom and l.qty-coalesce(l.cancelled_qty,0)=i.qty and l.selling_price=i.rate
		where o.status='Paid' and v.docstatus=1 and v.is_return=0
			and coalesce(i.rms_pos_order_item,'')=''
			and not exists (select 1 from `tabPOS Invoice Item` sibling
				where sibling.parent=i.parent and sibling.item_code=i.item_code and sibling.name!=i.name)
			and not exists (select 1 from `tabPOS Order Item` other
				where other.parent=o.name and coalesce(trim(other.modifiers),'') not in ('','[]'))
		group by i.name having count(*)=1
	""", as_dict=True)
	for row in rows:
		frappe.db.set_value("POS Invoice Item", row.invoice_line, "rms_pos_order_item", row.order_line,
			update_modified=False)
	return len(rows)


def preserve_pos_manager_payout_access():
	"""Move the former role-based payout grant onto existing manager profiles once."""
	for row in frappe.get_all("POS User", filters={"enabled": 1, "can_payout": 0}, fields=["name", "user"]):
		if {"POS Manager", "System Manager"}.intersection(frappe.get_roles(row.user)):
			frappe.db.set_value("POS User", row.name, "can_payout", 1)


def preserve_manager_invoice_history():
	"""Managers saw every cashier's invoices by role; keep that on their existing POS Users once."""
	for row in frappe.get_all("POS User", fields=["name", "user"]):
		if {"POS Manager", "System Manager"}.intersection(frappe.get_roles(row.user)):
			frappe.db.set_value("POS User", row.name, "can_view_all_invoices", 1, update_modified=False)


def migrate_print_dispatch_job_sources():
	"""Convert legacy job sources before Frappe validates them as links."""
	job = frappe.qb.DocType("Print Dispatch Job")
	(
		frappe.qb.update(job)
		.set(job.checkout_cart_key, job.document_name)
		.set(job.document_name, None)
		.set(job.document_type, None)
		.where(job.document_type == "Checkout Receipt")
	).run()
	frappe.db.set_value(
		"Print Dispatch Job",
		{"document_type": "Printer Test"},
		"document_type",
		"Print Device",
		update_modified=False,
	)


def copy_item_barcodes_to_selling_products():
	from rms.rms.doctype.selling_product.selling_product import mirror_item_barcodes

	for item in frappe.get_all("Selling Product", filters={"item": ["is", "set"]}, pluck="item"):
		if frappe.db.exists("Item", item):
			mirror_item_barcodes(frappe.get_doc("Item", item), touch=False)


def copy_item_valuation_rates_to_selling_products():
	frappe.db.sql("""
		update `tabSelling Product` product join `tabItem` item on item.name=product.item
		set product.valuation_rate=item.valuation_rate where product.maintain_stock=1
	""")


def place_store_invoice_fields():
	"""Keep the retail invoice labels in the Selling tab; without a position they open a tab of their own."""
	name = frappe.db.get_value("Custom Field", {"dt": "Store", "fieldname": "rms_invoice_detail_labels"})
	if name:
		frappe.db.set_value("Custom Field", name, "insert_after", "retail_return_days")
		frappe.clear_cache(doctype="Store")
