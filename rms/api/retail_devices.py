import frappe
from frappe import _

from rms.api import retail_inventory


@frappe.whitelist()
def label_codes(store, brand, order_type, product):
	doc, _session = retail_inventory.scoped_product(product, store, brand, order_type)
	price = doc.resolve_price(store, order_type, brand)
	currency = frappe.get_cached_value("Price List", price["price_list"], "currency")
	unit = frappe.get_cached_value("Item", doc.item, "stock_uom")
	codes = []
	for row in frappe.get_all("Item Barcode", filters={"parenttype":"Item", "parent":doc.item},
		fields=["barcode","uom"], order_by="idx"):
		uom = row.uom or unit
		rate = None
		if uom == doc.uom or not (doc.with_recipe or doc.modifier_groups):
			_factor, rate = retail_inventory.unit_price(doc, uom, None, price)
		codes.append(dict(barcode=row.barcode, uom=uom, price=rate, currency=currency))
	return codes


def print_receipt(invoice):
	format_name, letterhead = frappe.db.get_value(
		"POS Profile", invoice.pos_profile, ["print_format", "letter_head"]
	) or (None, None)
	if (
		format_name
		and format_name != "Standard"
		and not frappe.db.exists(
			"Print Format", {"name": format_name, "doc_type": "POS Invoice", "disabled": 0}
		)
	):
		frappe.throw(_("Select an enabled POS Invoice print format on this POS Profile."))
	return frappe.get_print(
		"POS Invoice",
		invoice.name,
		print_format=format_name or "Standard",
		no_letterhead=int(not letterhead),
		letterhead=letterhead or None,
	)
