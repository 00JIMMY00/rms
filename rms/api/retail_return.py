"""Return merchandise at current register prices without an original invoice."""

import frappe
from frappe import _
from frappe.utils import flt

from rms import retail_approval
from rms.api import pos, retail_credit, retail_invoice, retail_pricing
from rms.api.retail_register import current_session
from rms.reservation_payments import DEPOSIT_METHOD
from rms.stock import create_material_receipt
from rms.taxes import prevent_pos_item_price_autoinsert


def prepare(cart, session):
	if cart.get("name") or not cart.get("customer"):
		frappe.throw(_("Choose a customer and use a new cart for this return."))
	model = retail_invoice.price(dict(cart, receiptlessReturn=True), session)
	profile = frappe.get_doc("POS Profile", session.pos_profile)
	invoice = model.priced_invoice
	_mapping, components = retail_invoice.configure_invoice_items(model, invoice, profile)
	invoice.is_return = 1
	serials = set()
	for row in invoice.items:
		has_serial, has_batch = frappe.get_cached_value(
			"Item", row.item_code, ["has_serial_no", "has_batch_no"]
		)
		if has_batch and not frappe.db.exists(
			"Batch", dict(name=row.batch_no, item=row.item_code, disabled=0)
		):
			frappe.throw(_("Select an enabled batch for {0}.").format(row.item_code))
		if has_serial:
			sn = frappe.db.get_value(
				"Serial No",
				row.serial_no or "",
				["name", "item_code", "warehouse", "status", "batch_no", "company", "customer"],
				as_dict=True,
				for_update=True,
			)
			if (
				not sn
				or sn.name in serials
				or sn.item_code != row.item_code
				or sn.warehouse
				or sn.status != "Delivered"
				or sn.company != invoice.company
				or (sn.customer and sn.customer != invoice.customer)
				or (has_batch and sn.batch_no != row.batch_no)
				or flt(row.qty * row.conversion_factor, 6) != 1
			):
				frappe.throw(_("Select a delivered serial belonging to this customer and item."))
			serials.add(sn.name)
		row.qty *= -1
	for tax in invoice.taxes:
		if tax.charge_type == "Actual":
			tax.tax_amount *= -1
	invoice.discount_amount *= -1
	invoice.flags.rms_pos_rounding_method = (
		frappe.get_cached_value("Restaurant Brand", model.restaurant_brand, "pos_rounding_method")
		or "Nearest"
	)
	invoice.calculate_taxes_and_totals()
	amount = -flt(invoice.rounded_total, 2)
	if amount <= 0:
		frappe.throw(_("The return must have a positive value."))
	tenders = {r.mode_of_payment for r in session.payments} - {DEPOSIT_METHOD}
	methods = [
		r.mode_of_payment
		for r in profile.payments
		if r.allow_in_returns and r.mode_of_payment in tenders
	]
	return (
		model,
		invoice,
		components,
		dict(
			amount=amount,
			methods=methods,
			currency=invoice.currency,
			base_currency=model.pricing_context.base_currency,
			conversion_rate=invoice.conversion_rate,
			quote_hash=retail_invoice.price_details(cart, model)["quote_hash"],
		),
	)


@frappe.whitelist()
def preview(cart: dict):
	return prepare(cart, current_session(cart["store"]))[-1]


@frappe.whitelist(methods=["POST"])
def submit(
	cart: dict,
	outcome: str,
	expected_total,
	method=None,
	expected_currency=None,
	expected_rate=None,
	expected_quote=None,
	approval: dict | None = None,
):
	from erpnext.accounts.doctype.sales_invoice.sales_invoice import get_bank_cash_account

	session = current_session(cart["store"])
	if frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("Open the cashier session."))
	key = retail_credit.operation_id(cart.get("client_id"))
	# A recovered approval reference does not change the refund being retried.
	transaction_cart = {k: v for k, v in cart.items() if k != "discountApproval"}
	signature = retail_credit.fingerprint(
		[
			transaction_cart,
			outcome,
			method,
			format(retail_credit.money(expected_total), ".2f"),
			*(
				[expected_currency, flt(expected_rate), expected_quote]
				if expected_currency or expected_rate or expected_quote
				else []
			),
		]
	)
	prior = frappe.db.get_value(
		"POS Invoice",
		{"rms_retail_key": key},
		["name", "docstatus", "is_return", "rms_retail_cart", "rms_retail_session"],
		as_dict=True,
		for_update=True,
	)
	if prior:
		if (
			prior.docstatus == 1
			and prior.is_return
			and prior.rms_retail_session == session.name
			and frappe.parse_json(prior.rms_retail_cart).get("_request_hash") == signature
		):
			return _refund_result(frappe.get_doc("POS Invoice", prior.name), session)
		frappe.throw(_("This cart already belongs to a different transaction."))
	model, invoice, components, options = prepare(cart, session)
	retail_pricing.validate_reviewed_currency(frappe._dict(options), expected_currency, expected_rate)
	if expected_quote and options["quote_hash"] != expected_quote:
		frappe.throw(_("The return pricing changed. Review the refund again."))
	if outcome != "Refund" or method not in options["methods"]:
		frappe.throw(_("Choose an available refund method."))
	amount = options["amount"]
	if retail_credit.money(expected_total) != retail_credit.money(amount):
		frappe.throw(_("Return value changed. Review the return again."))
	grant = None
	permissions = pos.get_pos_capabilities()
	if approval or not (permissions["can_request_returns"] and permissions["can_return_without_invoice"]):
		payload = retail_invoice.approval_cart_details(cart, model)
		payload.update(amount=amount, mode_of_payment=method, return_outcome=outcome, comment=cart.get("order_notes"))
		ctx = retail_approval.context(retail_approval.RECEIPTLESS, session, key, payload)
		result = retail_approval.authorize(ctx, approval)
		if not result.get("approval"):
			return result
		grant = retail_approval.require_grant(ctx, result["approval"])
	invoice.rms_retail_session = session.name
	invoice.rms_retail_brand = cart["brand"]
	invoice.rms_retail_type = cart["order_type"]
	invoice.rms_retail_key = key
	invoice.rms_retail_cart = frappe.as_json(
		dict(lines=cart["lines"], outcome=outcome, _request_hash=signature)
	)
	invoice.remarks = cart.get("order_notes") or _("Return without original invoice")
	invoice.set("payments", [])
	invoice.append(
		"payments",
		dict(
			mode_of_payment=method,
			amount=-amount,
			account=get_bank_cash_account(method, invoice.company).get("account"),
			type=frappe.get_cached_value("Mode of Payment", method, "type"),
		),
	)
	actor = frappe.session.user
	try:
		frappe.set_user("Administrator")
		with (
			pos.allow_rms_cashier_session_pos_invoice(invoice, session, actor),
			prevent_pos_item_price_autoinsert(invoice),
		):
			invoice.flags.ignore_permissions = True
			from erpnext.stock.doctype.serial_and_batch_bundle.serial_and_batch_bundle import (
				create_serial_batch_no_ledgers,
			)

			for row in invoice.items:
				if row.serial_no:
					bundle = create_serial_batch_no_ledgers(
						[dict(serial_no=row.serial_no, batch_no=row.batch_no, qty=1)],
						row.as_dict(),
						invoice,
					)
					row.use_serial_batch_fields = 0
					row.serial_no = row.batch_no = None
					row.serial_and_batch_bundle = bundle.name
			invoice.insert(ignore_permissions=True)
			invoice.owner = actor
			frappe.db.set_value("POS Invoice", invoice.name, "owner", actor, update_modified=False)
			invoice.submit()
		if flt(invoice.rounded_total, 2) != -amount:
			frappe.throw(_("Posted return differs from the reviewed amount."))
		note = retail_credit.post_individual_invoice(invoice)
		if note.return_against or flt(note.outstanding_amount, 2) != 0:
			frappe.throw(_("Posted credit note differs from the return."))
		create_material_receipt(invoice.company, components, invoice.name)
	finally:
		frappe.set_user(actor)
	for approved in (grant, model.discount_grant):
		if approved:
			retail_approval.consume(approved, invoice.name)
	from rms.api.thermal_print import after_payment
	after_payment(invoice, session)
	return _refund_result(invoice, session)


def _refund_result(invoice, session):
	from rms.api.thermal_print import settings
	from rms.local_print import invoice_slip

	config = settings(invoice.pos_profile)
	if config and config.local_usb:
		return dict(pos_invoice=invoice.name, local_receipt=invoice_slip(invoice, session),
			auto_local_receipt=bool(config.rms_auto_receipt))
	return invoice.name
