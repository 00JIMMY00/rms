"""Read the submitted ERPNext invoice behind a register receipt."""

import frappe
from frappe import _
from frappe.utils import cint, flt

from rms.api import pos


@frappe.whitelist()
def get_receipt(order_name, invoice_name, return_name=None, include_local_slip=1):
	pos.require_pos_role()
	direct_notes = {}
	order = None
	if return_name:
		from rms.api.thermal_print import invoice_context
		invoice, session, _order, _guest = invoice_context(order_name, invoice_name, return_name, lookup=True)
		store, lines, check = session.store, {}, None
	elif order_name == invoice_name:
		from rms.api.retail_invoice import read_receipt
		invoice, session = read_receipt(invoice_name)
		store, lines, check = session.store, {}, None
		idx = 1
		for row in frappe.parse_json(invoice.rms_retail_cart or "{}").get("lines", []):
			direct_notes[idx] = row.get("notes")
			idx += 1 + len(row.get("modifiers") or [])
	else:
		order = frappe.get_doc("POS Order", order_name)
		pos.assert_store_access(order.store)
		pos.require_order_scope(order)
		session = pos.get_user_session(order.store)
		current_checkout = (
			session and session.name == order.cashier_session and pos.get_pos_capabilities().get("can_checkout")
		)
		if not current_checkout:
			pos.require_pos_action("can_view_sales_history")
			user = frappe.session.user
			owned = frappe.db.get_value("Cashier Session", order.cashier_session, "user") == user
			history_scope = pos.get_pos_sales_history_filters(
				order.store, user, frappe.get_roles(user), [order.cashier_session] if owned else [],
				pos.can_view_all_invoices(),
			)
			if not history_scope or order.status != "Paid":
				frappe.throw(_("This receipt is outside your sales history."), frappe.PermissionError)
		check = next(
			(row for row in order.guest_checks if row.pos_invoice == invoice_name and row.status == "Paid"), None
		)
		if not invoice_name or (invoice_name != order.pos_invoice and not check):
			frappe.throw(_("This invoice does not belong to the selected order."), frappe.PermissionError)
		invoice = frappe.get_doc("POS Invoice", invoice_name)
		if invoice.docstatus != 1:
			frappe.throw(_("Only submitted invoices have a receipt."))

		lines = {row.name: row for row in order.items}
		store = order.store
	items = []
	for item in invoice.items:
		line = lines.get(item.get("rms_pos_order_item"))
		items.append(
			{
				"title": item.item_name or item.item_code,
				"qty": item.qty,
				"amount": item.amount,
				"uom": item.uom,
				"notes": line.notes if line and line.item == item.item_code else direct_notes.get(item.get("idx")),
				"batch": item.get("batch_no"),
				"serials": item.get("serial_no"),
			}
		)
	payments = [{"mode_of_payment": row.mode_of_payment, "amount": row.amount} for row in invoice.payments]
	cash_methods = {
		row["mode_of_payment"]
		for row in payments
		if frappe.get_cached_value("Mode of Payment", row["mode_of_payment"], "type") == "Cash"
	}
	change = flt(invoice.change_amount)
	total = flt(invoice.rounded_total if invoice.rounded_total is not None else invoice.grand_total)
	discount = flt(invoice.discount_amount)
	tax = flt(invoice.total_taxes_and_charges)
	written_off = 0
	balance = invoice.outstanding_amount
	if balance and invoice.consolidated_invoice:
		from rms.api.retail_credit import invoice_write_off
		written_off = flt(invoice_write_off(invoice.consolidated_invoice, invoice.customer))
		balance = frappe.db.get_value("Sales Invoice", invoice.consolidated_invoice, "outstanding_amount")
	from rms.api.thermal_print import settings
	from rms.local_print import invoice_slip

	config = settings(invoice.pos_profile)
	local_slip = None
	if config and config.local_usb and cint(include_local_slip) and pos.get_pos_capabilities().get("can_reprint_receipts"):
		receipt_session = frappe.get_doc("Cashier Session", order.cashier_session) if order else session
		local_slip = invoice_slip(invoice, receipt_session, order, check.guest_name if check else None)
	return {
		"local_receipt": local_slip,
		"local_usb": bool(config and config.local_usb),
		"due_date": invoice.due_date,
		"at_sale": invoice.outstanding_amount,
		"written_off": written_off,
		"invoice": invoice.name,
		"date": invoice.posting_date,
		"time": str(invoice.posting_time or "").split(".")[0],
		"store": frappe.get_cached_value("Store", store, "title"),
		"customer": invoice.customer_name,
		"guest": check.guest_name if check else None,
		"currency": invoice.currency,
		"base_currency": frappe.get_cached_value("Company", invoice.company, "default_currency"),
		"base_total": flt(invoice.base_rounded_total if invoice.base_rounded_total is not None else invoice.base_grand_total),
		"conversion_rate": flt(invoice.conversion_rate),
		"items": items,
		"subtotal": flt(invoice.grand_total) - tax + discount,
		"discount": discount,
		"tax": tax,
		"rounding": flt(total - flt(invoice.grand_total), 2),
		"total": total,
		"payments": pos.allocate_change_to_order_payments(payments, change, cash_methods),
		"loyalty_points": invoice.get("loyalty_points") or 0,
		"loyalty_value": flt(flt(invoice.get("loyalty_amount")) / flt(invoice.get("conversion_rate") or 1), 2),
		"received": sum(flt(row["amount"]) for row in payments),
		"change": change,
		"cash_change": change
		<= sum(flt(row["amount"]) for row in payments if row["mode_of_payment"] in cash_methods),
		"outstanding": flt(balance),
	}
