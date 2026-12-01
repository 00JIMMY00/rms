"""Purchase-item shelf and last local invoiced costs for the retail register."""

import frappe
from frappe.utils import cint, cstr, flt

from rms.api import pos
from rms.api.retail_documents import store_context

PAGE_SIZE = 40


def _purchase_costs(store, names):
	if not names or not frappe.has_permission("Purchase Invoice", "read"):
		return {}
	# The ledger stores the base rate per purchase UOM; the shelf uses stock UOM.
	rows = frappe.db.sql(
		"""
		select invoice, item_code, cost from (
			select pi.name as invoice, line.item_code,
				line.base_rate / line.conversion_factor as cost,
				row_number() over (
					partition by line.item_code order by pi.posting_date desc,
					pi.posting_time desc, pi.creation desc, pi.name desc, line.idx desc
				) as seq
			from `tabPurchase Invoice Item` line
			inner join `tabPurchase Invoice` pi on pi.name = line.parent
			where pi.docstatus = 1 and pi.is_return = 0 and pi.company = %(company)s
				and pi.rms_document_store = %(store)s and line.item_code in %(items)s
				and line.conversion_factor > 0 and line.qty > 0
		) ranked where seq = 1
		""",
		{"company": store.company, "store": store.name, "items": names},
		as_dict=True,
	)
	if not rows:
		return {}
	allowed = set(
		frappe.get_list(
			"Purchase Invoice",
			filters={"name": ["in", [row.invoice for row in rows]]},
			pluck="name",
			limit_page_length=0,
		)
	)
	return {row.item_code: flt(row.cost) for row in rows if row.invoice in allowed and row.cost > 0}


@frappe.whitelist()
def catalog(store, term="", start=0):
	pos.require_pos_action("can_use_retail_documents")
	context = store_context(store)
	search = cstr(term).strip()[:140]
	items = frappe.get_list(
		"Item",
		filters={"disabled": 0, "is_purchase_item": 1, "has_variants": 0},
		or_filters={key: ["like", "%" + search + "%"] for key in ("name", "item_name")} if search else None,
		fields=["name", "item_name as title", "image", "stock_uom as uom"],
		order_by="item_name asc, name asc",
		limit_start=max(cint(start), 0),
		limit_page_length=PAGE_SIZE + 1,
	)
	has_more = len(items) > PAGE_SIZE
	items = items[:PAGE_SIZE]
	names = [row.name for row in items]
	costs = _purchase_costs(context, names)
	barcodes = {}
	if names:
		for row in frappe.get_all(
			"Item Barcode",
			filters={"parenttype": "Item", "parent": ["in", names]},
			fields=["parent", "barcode", "uom"],
			order_by="idx asc, name asc",
			limit_page_length=0,
		):
			barcodes.setdefault((row.parent, row.uom or ""), row.barcode)
	for item in items:
		item.rate = costs.get(item.name)
		item.barcode = barcodes.get((item.name, item.uom)) or barcodes.get((item.name, ""))
	return {
		"items": items,
		"has_more": has_more,
		"currency": frappe.get_cached_value("Company", context.company, "default_currency"),
	}
