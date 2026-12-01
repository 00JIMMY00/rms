"""Invoice-backed carts for the retail register."""

import json
from collections import defaultdict
from types import SimpleNamespace

import frappe
from frappe import _
from frappe.utils import flt, nowdate

from rms.api import pos, retail_credit
from rms.api.retail_register import current_session
from rms.rms.doctype.pos_order.pos_order import SalePricing
from rms.reservation_payments import DEPOSIT_METHOD
from rms.snapshots import parse_json_rows
from rms.stock import create_material_issue
from rms.taxes import prevent_pos_item_price_autoinsert


class RetailCart(SalePricing, SimpleNamespace):
	def get_doc_before_save(self):
		return None


def price(cart, session):
	brand, kind = cart["brand"], cart["order_type"]
	if brand not in {b["name"] for b in pos.get_brands(session.store)}:
		frappe.throw(_("Choose a brand available in this store."))
	template = next(
		(r["tax_template"] for r in pos.get_order_types(session.store) if r["name"] == kind), None
	)
	if not template:
		frappe.throw(_("Select an available sale type with a tax template."))
	customer = cart.get("customer") or frappe.get_cached_value("POS Profile", session.pos_profile, "customer")
	pos._get_pos_customer(customer)
	discount = cart.get("pendingDiscount") or {}
	if discount.get("value"):
		pos.require_pos_action("can_apply_manual_discount")
	lines = [
		frappe._dict(
			name=str(i),
			selling_product=r["product"],
			qty=flt(r["qty"]),
			option_parent=r.get("option_parent"),
			modifiers=json.dumps(r.get("modifiers") or []),
		)
		for i, r in enumerate(cart["lines"])
	]
	model = RetailCart(
		store=session.store,
		restaurant_brand=brand,
		order_type=kind,
		cashier_session=session.name,
		customer=customer,
		items=lines,
		payments=[],
		flags=frappe._dict(),
		status="Draft",
		dining_table=None,
		sales_taxes_and_charges_template=template,
		discount_type=discount.get("type"),
		discount_value=discount.get("value"),
		discount_reason=discount.get("reason"),
		discount_scope=frappe.get_cached_value("Store", session.store, "manual_discount_scope")
		or "Net Total",
	)
	model.resolve_items()
	for r in lines:
		if frappe.get_cached_value("UOM", r.uom, "must_be_whole_number") and r.qty % 1:
			frappe.throw(_("Enter a whole quantity for this item."))
	return model


def configure_invoice_items(model, invoice, profile):
	mapping = frappe.db.get_value(
		"Order Type Account Mapping",
		{"parent": model.order_type, "company": profile.company},
		["income_account", "cost_of_goods_sold_account"],
		as_dict=True,
	)
	if not mapping:
		frappe.throw(_("Configure sale type accounts."))
	components = []
	idx = 0
	for line in model.items:
		for product in [line.selling_product] + [m.modifier_product for m in parse_json_rows(line.modifiers)]:
			row = invoice.items[idx]
			idx += 1
			row.item_name, row.description = frappe.get_cached_value(
				"Item", row.item_code, ["item_name", "description"]
			)
			row.description = row.description or row.item_name
			row.income_account = mapping.income_account
			row.expense_account = mapping.cost_of_goods_sold_account
			recipe = [c for c in parse_json_rows(line.recipe_snapshot) if c.source_selling_product == product]
			row.rms_retail_components = frappe.as_json(recipe)
			components.extend(recipe)
	return mapping, components


@frappe.whitelist()
def quote(cart: dict):
	model = price(cart, current_session(cart["store"]))
	return dict(
		total=model.grand_total, subtotal=model.subtotal, tax=model.tax_total, discount=model.discount_amount
	)


def scope(invoice):
	if not invoice.rms_retail_session:
		frappe.throw(_("Choose a retail invoice."))
	session = frappe.get_doc("Cashier Session", invoice.rms_retail_session)
	pos.assert_store_access(session.store)
	pos.require_pos_scope("brand", invoice.rms_retail_brand)
	pos.require_pos_scope("order_type", invoice.rms_retail_type)
	return session


def own_draft(name):
	invoice = frappe.get_doc("POS Invoice", name, for_update=True)
	session = scope(invoice)
	if current_session(session.store).name != session.name or invoice.docstatus:
		frappe.throw(_("This cart is no longer open in your session."))
	return invoice


@frappe.whitelist()
def held(session_name):
	session = frappe.get_doc("Cashier Session", session_name)
	if current_session(session.store).name != session.name:
		frappe.throw(_("Choose your open session."))
	return [
		dict(name=r.name, status="Draft")
		for r in frappe.get_all(
			"POS Invoice",
			filters={"docstatus": 0, "rms_retail_session": session.name},
			fields=["name", "rms_retail_brand", "rms_retail_type"],
		)
		if pos.is_pos_scope_allowed("brand", r.rms_retail_brand)
		and pos.is_pos_scope_allowed("order_type", r.rms_retail_type)
	]


@frappe.whitelist()
def load(name):
	doc = own_draft(name)
	cart = json.loads(doc.rms_retail_cart)
	cart.pop("_request_hash", None)
	return dict(
		cart,
		name=name,
		modified=str(doc.modified),
		status="Draft",
		grand_total=doc.grand_total,
		subtotal=doc.net_total,
		tax_total=doc.total_taxes_and_charges,
	)


@frappe.whitelist(methods=["POST"])
def discard(name, modified):
	pos.require_pos_action("can_cancel_orders")
	doc = own_draft(name)
	if str(doc.modified) != modified:
		frappe.throw(_("Reload this cart before discarding it."))
	frappe.delete_doc("POS Invoice", name, ignore_permissions=True)


@frappe.whitelist(methods=["POST"])
def save(cart: dict, payments=None, credit_due_date=None, expected_total=None):
	if cart.get("receiptlessReturn"):
		frappe.throw(_("Use return checkout for this cart."))
	checkout = payments is not None
	session = current_session(cart["store"])
	if frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("Open the cashier session."))
	key = retail_credit.operation_id(cart.get("client_id"))
	rows = frappe.parse_json(payments or "[]")
	if not isinstance(rows, list) or any(not isinstance(r, dict) for r in rows):
		frappe.throw(_("Choose valid payment rows."))
	snapshot = dict(
		cart, lines=[{k: v for k, v in line.items() if k != "customFields"} for line in cart["lines"]]
	)
	request_hash = retail_credit.fingerprint(
		[
			{
				field: snapshot.get(field)
				for field in (
					"store",
					"customer",
					"brand",
					"order_type",
					"order_notes",
					"pendingDiscount",
					"lines",
				)
			},
			rows if checkout else None,
			credit_due_date,
			flt(expected_total) if checkout else None,
		]
	)
	snapshot["_request_hash"] = request_hash
	prior = frappe.db.get_value(
		"POS Invoice",
		{"rms_retail_key": key},
		["name", "docstatus", "rms_retail_session", "modified", "rms_retail_cart"],
		as_dict=True,
		for_update=True,
	)
	if prior:
		if prior.rms_retail_session != session.name or prior.docstatus == 2:
			frappe.throw(_("This cart is unavailable."))
		same_request = json.loads(prior.rms_retail_cart or "{}").get("_request_hash") == request_hash
		if same_request and not checkout and prior.docstatus == 0:
			return load(prior.name)
		if same_request and prior.docstatus == 1 and checkout:
			scope(frappe.get_doc("POS Invoice", prior.name))
			return dict(status="Paid", pos_invoice=prior.name, order_name=prior.name)
		if prior.docstatus or cart.get("name") != prior.name or str(prior.modified) != cart.get("modified"):
			frappe.throw(_("This cart changed. Resume it from the cart list."))
	elif cart.get("name"):
		frappe.throw(_("The saved invoice could not be found."))
	model = price(cart, session)
	profile = frappe.get_doc("POS Profile", session.pos_profile)
	invoice = model.calculate_tax_preview(apply_discount=True, return_invoice=True)
	rule = (
		frappe.get_cached_value("Restaurant Brand", model.restaurant_brand, "pos_rounding_method")
		or "Nearest"
	)
	from rms.pos_rounding import round_pos_payable

	total = flt(round_pos_payable(invoice.grand_total, rule), 2)
	if checkout and (
		expected_total is None or retail_credit.money(expected_total) != retail_credit.money(total)
	):
		frappe.throw(_("The price changed. Reopen checkout."))
	allowed = {r.mode_of_payment for r in session.payments} - {DEPOSIT_METHOD}
	if len({r.get("mode_of_payment") for r in rows}) != len(rows):
		frappe.throw(_("Enter one amount per payment method."))
	if any(
		r.get("mode_of_payment") not in allowed or retail_credit.money(r.get("amount")) <= 0 for r in rows
	):
		frappe.throw(_("Choose a valid session tender and amount."))
	credit = (
		retail_credit.validate_credit_sale(model, rows, total, credit_due_date)
		if checkout and credit_due_date
		else 0
	)
	if checkout:
		model.validate_stock_available()
		pos.validate_payment_change(rows, total - credit)
		if sum(
			retail_credit.money(r["amount"])
			for r in rows
			if frappe.get_cached_value("Mode of Payment", r["mode_of_payment"], "type") != "Cash"
		) > retail_credit.money(total):
			frappe.throw(_("Only cash can fund change."))
	mapping, components = configure_invoice_items(model, invoice, profile)
	if prior:
		doc = own_draft(prior.name)
		for field in (
			"customer",
			"customer_name",
			"debit_to",
			"party_account_currency",
			"currency",
			"conversion_rate",
			"taxes_and_charges",
			"apply_discount_on",
			"discount_amount",
			"additional_discount_percentage",
			"items",
			"taxes",
		):
			value = invoice.get(field)
			doc.set(
				field, [dict(r.as_dict(), name=None) for r in value] if isinstance(value, list) else value
			)
		invoice = doc
	invoice.update(
		dict(
			rms_retail_session=session.name,
			rms_retail_key=key,
			rms_retail_cart=frappe.as_json(snapshot),
			rms_retail_brand=model.restaurant_brand,
			rms_retail_type=model.order_type,
			remarks=cart.get("order_notes"),
			due_date=credit_due_date or nowdate(),
			outstanding_amount=credit,
			posting_date=nowdate(),
			account_for_change_amount=profile.account_for_change_amount,
		)
	)
	from erpnext.accounts.doctype.sales_invoice.sales_invoice import get_bank_cash_account

	invoice.set("payments", [])
	for r in rows or [dict(mode_of_payment=profile.payments[0].mode_of_payment, amount=0)]:
		method = r["mode_of_payment"]
		invoice.append(
			"payments",
			dict(
				mode_of_payment=method,
				amount=flt(r["amount"]),
				type=frappe.get_cached_value("Mode of Payment", method, "type"),
				account=get_bank_cash_account(method, invoice.company).get("account"),
			),
		)
	invoice.flags.rms_pos_rounding_method = rule
	actor = frappe.session.user
	try:
		frappe.set_user("Administrator")
		with (
			pos.allow_rms_cashier_session_pos_invoice(invoice, session, actor),
			prevent_pos_item_price_autoinsert(invoice),
		):
			invoice.flags.ignore_permissions = True
			invoice.save(ignore_permissions=True)
			invoice.owner = actor
			frappe.db.set_value("POS Invoice", invoice.name, "owner", actor, update_modified=False)
			if checkout:
				if flt(invoice.rounded_total, 2) != total:
					frappe.throw(_("Invoice payable changed."))
				invoice.submit()
				create_material_issue(
					profile.company, components, mapping.cost_of_goods_sold_account, invoice.name
				)
				if credit:
					sale = retail_credit.post_individual_invoice(invoice)
					if flt(sale.outstanding_amount, 2) != credit or str(sale.due_date) != credit_due_date:
						frappe.throw(_("Posted credit differs from checkout."))
	finally:
		frappe.set_user(actor)
	if checkout:
		return dict(status="Paid", pos_invoice=invoice.name, order_name=invoice.name)
	return dict(
		cart,
		name=invoice.name,
		status="Draft",
		modified=str(invoice.modified),
		grand_total=model.grand_total,
		subtotal=model.subtotal,
		tax_total=model.tax_total,
	)


def history(store):
	user = frappe.session.user
	filters = {"status": ["in", ["Open", "Closing", "Closed"]], "store": store}
	if user != "Administrator" and not {"System Manager", "POS Manager"}.intersection(frappe.get_roles()):
		filters["user"] = user
	sessions = frappe.get_all("Cashier Session", filters=filters, pluck="name")
	rows = frappe.get_all(
		"POS Invoice",
		filters={"docstatus": 1, "rms_retail_session": ["in", sessions]},
		fields=["name", "rms_retail_brand", "rms_retail_type"],
		order_by="creation desc",
		limit_page_length=100,
	)
	return [
		dict(name=r.name, pos_invoice=r.name)
		for r in rows
		if pos.is_pos_scope_allowed("brand", r.rms_retail_brand)
		and pos.is_pos_scope_allowed("order_type", r.rms_retail_type)
	]


def read_receipt(name):
	doc = frappe.get_doc("POS Invoice", name)
	session = scope(doc)
	if doc.docstatus != 1:
		frappe.throw(_("Submit the invoice before viewing its receipt."))
	current = pos.get_user_session(session.store)
	if not current or current.name != session.name:
		pos.require_pos_action("can_view_sales_history")
		if session.user != frappe.session.user and not {"System Manager", "POS Manager"}.intersection(
			frappe.get_roles()
		):
			frappe.throw(_("Receipt outside your sales history."), frappe.PermissionError)
	return doc, session


def tenders(session):
	if not session:
		return []
	rows = []
	docs = frappe.get_all(
		"POS Invoice",
		filters={"rms_retail_session": session, "docstatus": 1},
		fields=[
			"name",
			"is_return",
			"customer",
			"creation",
			"change_amount",
			"rms_retail_brand",
			"rms_retail_type",
		],
	)
	if not docs:
		return []
	by_invoice = defaultdict(list)
	for payment in frappe.get_all(
		"Sales Invoice Payment",
		filters={"parenttype": "POS Invoice", "parent": ["in", [d.name for d in docs]]},
		fields=["parent", "mode_of_payment", "amount", "type"],
		order_by="idx",
	):
		by_invoice[payment.parent].append(payment)
	for doc in docs:
		payments = by_invoice[doc.name]
		if doc.is_return:
			net_payments = [p for p in payments if p.amount < 0]
		else:
			net_payments = pos.allocate_change_to_order_payments(
				payments, doc.change_amount, {p.mode_of_payment for p in payments if p.type == "Cash"}
			)
		for p in net_payments:
			rows.append(
				frappe._dict(
					**p,
					invoice=doc.name,
					customer=doc.customer,
					date=doc.creation,
					brand=doc.rms_retail_brand,
					order_type=doc.rms_retail_type,
				)
			)
	return rows
