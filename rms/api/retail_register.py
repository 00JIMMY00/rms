"""Read models and retry-safe order creation for the standalone retail register."""

import hashlib
import json
from collections import defaultdict
from uuid import UUID

import frappe
from frappe import _
from frappe.utils import flt

from rms.api import pos


@frappe.whitelist()
def catalog(store, brand, order_type):
	"""Enrich only products that RMS made visible in this register's menu."""
	products = pos.get_catalog(store, brand, order_type, full_menu=1)
	if not products:
		return []
	names = [row["name"] for row in products]
	# Match SellingProduct.get_effective_defaults without loading a Document per SKU.
	details = frappe.db.sql(
		"""
		select p.name, p.item, case when p.maintain_stock = 1 then
			coalesce(b.actual_qty, 0) - coalesce(b.reserved_qty, 0) end as stock
		from `tabSelling Product` p
		join `tabStore` s on s.name = %(store)s
		left join `tabProduct Category` c on c.name = p.product_category
		left join `tabWarehouse` w on w.name = c.default_warehouse
			and w.company = s.company and w.is_group = 0 and w.disabled = 0
		left join `tabBin` b on b.item_code = p.item and b.warehouse = coalesce(
			case when p.default_store = s.name then nullif(p.default_warehouse, '') end,
			w.name, s.default_warehouse)
		where p.name in %(products)s
	""",
		{"store": store, "products": names},
		as_dict=True,
	)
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
		# Selling products have a fixed UOM. A case barcode must never ring up as a single unit.
		row.update(
			stock=info.stock,
			has_modifiers=row["name"] in configurable,
			barcodes=[code.barcode for code in barcodes[info.item] if not code.uom or code.uom == row["uom"]],
		)
	return products


def current_session(store):
	pos.require_pos_action("can_checkout")
	pos.assert_store_access(store)
	session = pos.get_user_session(store)
	if not session or session.status != "Open":
		frappe.throw(_("Open a cashier session for this store first."))
	return session


@frappe.whitelist(methods=["POST"])
def create_order(request_id, order_data):
	"""One committed POS Order per cashier/session/client draft, including retries."""
	data = frappe.parse_json(order_data)
	session = current_session(data.get("store"))
	if data.get("name"):
		frappe.throw(_("This request is for a new order."))
	try:
		key = f"Retail POS-{session.name}-{UUID(request_id).hex}"
	except (TypeError, ValueError, AttributeError):
		frappe.throw(_("Invalid register request ID."))
	fingerprint = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
	# A second request waits for both the order and its receipt to commit or roll back.
	if frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("The cashier session is no longer open."))
	receipt = frappe.db.get_value(
		"Integration Request", key, ["output", "data"], as_dict=True, for_update=True
	)
	if receipt:
		result = json.loads(receipt.output)
		if receipt.data != fingerprint:
			return {"conflict": True, "name": result["name"], "modified": result["modified"]}
		return result
	result = pos.save_order(data)
	record = frappe.get_doc(
		{
			"doctype": "Integration Request",
			"integration_request_service": "RMS Retail POS",
			"reference_doctype": "POS Order",
			"reference_docname": result["name"],
			"status": "Completed",
			"output": frappe.as_json(result),
			"data": fingerprint,
		}
	)
	record.flags._name = key
	record.insert(ignore_permissions=True)
	return result


@frappe.whitelist()
def balances(store):
	pos.require_pos_role()
	pos.assert_store_access(store)
	session = pos.get_user_session(store)
	if not session:
		frappe.throw(_("No cashier session is open."))
	session.update_expected_amounts()
	return [
		{"method": row.mode_of_payment, "expected": row.expected_amount, "actual": row.actual_amount}
		for row in session.payments
	]


@frappe.whitelist()
def quote(store, brand, order_type, customer, items, discount=None):
	session = current_session(store)
	pos.require_pos_scope("brand", brand)
	pos.require_pos_scope("order_type", order_type)
	if brand not in {row["name"] for row in pos.get_brands(store)}:
		frappe.throw(_("Select a brand assigned to the store."))
	tax = next((row["tax_template"] for row in pos.get_order_types(store) if row["name"] == order_type), None)
	if not tax:
		frappe.throw(_("Configure the store's order type tax template."))
	doc = frappe.new_doc("POS Order")
	doc.update(
		{
			"store": store,
			"cashier_session": session.name,
			"restaurant_brand": brand,
			"order_type": order_type,
			"customer": customer,
			"sales_taxes_and_charges_template": tax,
		}
	)
	for row in frappe.parse_json(items):
		doc.append(
			"items",
			{
				"selling_product": row["selling_product"],
				"qty": flt(row["qty"]),
				"option_parent": row.get("option_parent"),
				"modifiers": json.dumps(row.get("modifiers") or []),
			},
		)
	if discount:
		discount = frappe.parse_json(discount)
		if flt(discount.get("value")):
			pos.require_pos_action("can_apply_manual_discount")
		doc.discount_scope = frappe.get_cached_value("Store", store, "manual_discount_scope") or "Net Total"
		doc.discount_type = discount["type"]
		doc.discount_value = flt(discount["value"])
		doc.discount_reason = discount.get("reason")
		# An unsaved estimate can display an above-limit request. Checkout obtains approval.
		doc.flags.discount_approval_authorized = True
	doc.resolve_items()
	return {
		"subtotal": doc.subtotal,
		"discount": doc.discount_amount,
		"tax": doc.tax_total,
		"total": doc.grand_total,
	}


@frappe.whitelist(methods=["POST"])
def settle(
	order_name,
	expected_modified,
	payments,
	guest_check_name=None,
	deposit_amount=0,
	discount_type=None,
	discount_value=None,
	discount_reason=None,
	discount_approval_code=None,
	discount_approval_approver=None,
):
	"""Collect only the order version shown on the till, under the same lock as invoicing."""
	pos.require_pos_action("can_checkout")
	order = frappe.get_doc("POS Order", order_name, for_update=True)
	pos.assert_store_access(order.store)
	pos.require_order_scope(order)
	session = pos.get_user_session(order.store)
	if not session or session.status != "Open" or session.name != order.cashier_session:
		frappe.throw(_("This order does not belong to your open Cashier Session."), frappe.PermissionError)

	check = next((row for row in order.guest_checks if row.name == guest_check_name), None)
	if guest_check_name and not check:
		frappe.throw(_("Guest check was not found."))
	if not check and order.guest_checks:
		frappe.throw(_("Choose a guest check for payment."))
	invoice = check.pos_invoice if check else order.pos_invoice
	if invoice:
		return {"pos_invoice": invoice, "status": order.status}
	if not expected_modified or frappe.utils.get_datetime(expected_modified) != frappe.utils.get_datetime(
		order.modified
	):
		return {"conflict": True}
	return pos.pay_order(
		order.name,
		payments,
		guest_check_name=guest_check_name,
		deposit_amount=deposit_amount,
		discount_type=discount_type,
		discount_value=discount_value,
		discount_reason=discount_reason,
		discount_approval_code=discount_approval_code,
		discount_approval_approver=discount_approval_approver,
	)
