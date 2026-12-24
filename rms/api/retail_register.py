"""Read models for the standalone retail register."""

from collections import defaultdict

import frappe
from frappe import _
from frappe.utils import cint, flt

from rms import checkout_queue, registers
from rms.api import pos


@frappe.whitelist()
def catalog(store, brand, order_type, search=None):
	"""Enrich only products that RMS made visible in this register's menu."""
	return _catalog(store, brand, order_type, search)


@frappe.whitelist()
def scan_catalog(store, brand, order_type, returning=0):
	from rms.api.retail_inventory import scan_snapshot

	session = current_session(store)
	products = _catalog(store, brand, order_type, with_units=True)
	profile = frappe.get_cached_doc("POS Profile", session.pos_profile)
	return scan_snapshot(products, profile, store, brand, order_type, bool(cint(returning)))


def _catalog(store, brand, order_type, search=None, with_units=False):
	products = pos._catalog_rows(store, brand, order_type, search=search, limit=50,
		full_menu=int(not search), scan_snapshot=with_units)
	if not products:
		return []
	names = [row["name"] for row in products]
	# Match SellingProduct.get_effective_defaults without loading a Document per SKU.
	details = frappe.db.sql(
		"""
		select p.name, p.item, p.with_recipe, i.stock_uom, i.description, i.has_serial_no, i.has_batch_no, coalesce(
			case when p.default_store = s.name then nullif(p.default_warehouse, '') end,
			w.name, s.default_warehouse) as warehouse,
			p.maintain_stock, case when i.stock_uom = p.uom then 1 else u.conversion_factor end as factor
		from `tabSelling Product` p
		join `tabStore` s on s.name = %(store)s
		left join `tabItem` i on i.name = p.item
		left join `tabUOM Conversion Detail` u on u.parenttype = 'Item' and u.parent = i.name and u.uom = p.uom
		left join `tabProduct Category` c on c.name = p.product_category
		left join `tabWarehouse` w on w.name = c.default_warehouse
			and w.company = s.company and w.is_group = 0 and w.disabled = 0
		where p.name in %(products)s
	""",
		{"store": store, "products": names},
		as_dict=True,
	)
	from erpnext.accounts.doctype.pos_invoice.pos_invoice import get_available_stock_qty

	keys = {(row.item, row.warehouse) for row in details if row.maintain_stock and row.item and row.warehouse}
	available = get_available_stock_qty(keys)[0] if keys else {}
	by_name = {row.name: row for row in details}
	items = [row.item for row in details if row.item]
	barcodes = defaultdict(list)
	if items:
		for row in frappe.get_all(
			"Item Barcode",
			filters={"parenttype": "Item", "parent": ["in", items]},
			fields=["parent", "barcode", "uom"],
			order_by="idx asc",
		):
			barcodes[row.parent].append(row)
	configurable = set(
		frappe.get_all(
			"Selling Product Modifier Group",
			filters={"parenttype": "Selling Product", "parent": ["in", names]},
			pluck="parent",
		)
	)
	for row in products:
		info = by_name[row["name"]]
		if with_units:
			row.update(stock_uom=info.stock_uom, factor=info.factor, with_recipe=info.with_recipe,
				barcode_units=[(code.barcode, code.uom or row["uom"]) for code in barcodes[info.item]])
		row.update(
			stock=flt(available.get((info.item, info.warehouse), 0) / info.factor, 6) if info.maintain_stock and info.factor else None,
			warehouse=info.warehouse,
			item_code=info.item,
			has_modifiers=row["name"] in configurable,
			barcodes=[code.barcode for code in barcodes[info.item]],
			description=frappe.utils.strip_html(info.description or ""),has_serial=bool(info.has_serial_no),has_batch=bool(info.has_batch_no),
		)
	return products


def current_session(store):
	pos.require_pos_action("can_checkout")
	pos.assert_store_access(store)
	session = pos.get_user_session(store)
	if not session or session.status != "Open":
		frappe.throw(_("Open a cashier session for this store first."))
	registers.assert_device(session)
	return session


@frappe.whitelist()
def balances(store, include_checkouts=0):
	pos.require_pos_role()
	pos.assert_store_access(store)
	session = pos.get_user_session(store)
	if not session:
		frappe.throw(_("No cashier session is open."))
	session.update_expected_amounts()
	rows = [
		{"method": row.mode_of_payment, "opening": row.opening_amount, "expected": row.expected_amount, "actual": row.actual_amount}
		for row in session.payments
	]
	if not pos.get_pos_capabilities().get("can_view_expected_amounts"):
		rows = [{"method": row["method"], "actual": row["actual"]} for row in rows]
	if cint(include_checkouts):
		checkouts = session.unresolved_retail_checkouts(include_payload=True) if session.status == "Open" else []
		for row in checkouts:
			payload = frappe.parse_json(row.pop("data") or "{}")
			row.update(customer=payload.get("cart", {}).get("customer"),
				total=payload.get("expected_total"), currency=payload.get("expected_currency"))
		return {"balances": rows, "checkouts": checkouts, "deposit": session.deposit_amount}
	return rows


@frappe.whitelist(methods=["POST"])
def retry_failed_checkout(store, name, modified):
	session = current_session(store)
	if frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("Open the cashier session."))
	request = next((row for row in session.unresolved_retail_checkouts(for_update=True) if row.name == name), None)
	if not request or request.status != "Failed" or str(request.modified) != modified:
		frappe.throw(_("This failed checkout has changed. Refresh shift reconciliation."))
	# The original print job may already have reached the printer. Retry only the saved invoice payload.
	frappe.db.set_value(checkout_queue.REQUEST, name, {"status": "Queued", "error": None})
	frappe.db.after_commit.add(lambda: checkout_queue.wake(name))
