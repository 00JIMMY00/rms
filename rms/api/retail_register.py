"""Read models and retry-safe order creation for the standalone retail register."""

import hashlib
import json
from collections import defaultdict
from decimal import Decimal, InvalidOperation
from uuid import UUID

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
	credit_due_date=None,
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
	if pos.has_unconfirmed_items(order):
		order.confirm()
	validate_register_tenders(
		order, check, payments, deposit_amount, discount_type, discount_value, discount_reason
	)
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
		credit_due_date=credit_due_date,
	)


def validate_register_tenders(
	order, check, payments, deposit_amount, discount_type, discount_value, discount_reason
):
	"""Only cash can fund change. RMS still validates methods, approval and deposit ownership."""
	rows = frappe.parse_json(payments)
	if not isinstance(rows, list):
		frappe.throw(_("Enter valid payment rows."))
	non_cash = Decimal(0)
	for row in rows:
		try:
			amount = Decimal(str(row["amount"]))
			if (
				not amount.is_finite()
				or amount < 0
				or amount > Decimal("90071992547409.91")
				or amount != amount.quantize(Decimal("0.01"))
			):
				raise ValueError
			method = row["mode_of_payment"]
		except (KeyError, ValueError, TypeError, InvalidOperation):
			frappe.throw(_("Enter a valid payment amount with up to two decimals."))
		if frappe.get_cached_value("Mode of Payment", method, "type") != "Cash":
			non_cash += amount
	if not non_cash:
		return
	total = check.grand_total if check else order.grand_total
	if discount_value is not None:
		preview = pos.preview_order_discount(
			order.name,
			discount_type or "Percentage",
			discount_value,
			discount_reason or "",
			guest_check_name=check.name if check else None,
		)
		total = preview["grand_total"]
	from rms.pos_rounding import round_pos_payable

	rule = frappe.get_cached_value("Restaurant Brand", order.restaurant_brand, "pos_rounding_method")
	payable = Decimal(str(flt(round_pos_payable(total, rule), 2))) - Decimal(str(flt(deposit_amount, 2)))
	if non_cash > payable:
		frappe.throw(_("Non-cash payments cannot exceed the amount due. Reduce a payment amount."))
