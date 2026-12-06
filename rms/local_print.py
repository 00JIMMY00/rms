"""Receipt data carried by normal POS responses for rendering on the register."""

import frappe
from frappe.utils import flt

from rms.thermal import kitchen_lines, line


def usb_device(device):
	return bool(
		device
		and frappe.db.get_value("Network Printer Settings", device, "rms_delivery_channel")
		== "Workstation USB"
	)


def selected(device=None):
	request = getattr(frappe.local, "request", None)
	return bool(request and request.headers.get("X-RMS-Workstation-Print") == "1") or usb_device(device)


def slip(reference, store, rows, identifier):
	return dict(id=identifier, reference=reference, store=store, rows=rows)


def invoice_slip(invoice, session, order=None, guest=None):
	def money(amount):
		return f"{flt(amount):,.{invoice.precision('grand_total')}f}"

	store = session.store
	total = invoice.rounded_total if invoice.rounded_total is not None else invoice.grand_total
	rows = [
		line(frappe.db.get_value("Store", store, "title") or store, "center"),
		line("مرتجع / RETURN" if invoice.is_return else "إيصال / RECEIPT", "heading"),
		line(invoice.name, "center"),
		line(f"{invoice.posting_date} · {str(invoice.posting_time or '').split('.')[0]}", "center"),
		line(session.user),
		line(invoice.customer_name or invoice.customer),
	]
	for value in (order.dining_table if order else None, guest):
		if value:
			rows.append(line(value))
	rows.append(line("", "rule"))
	for item in invoice.items:
		rows.extend(
			[
				line(item.item_name or item.item_code, "item"),
				line(f"{flt(item.qty):g} × {money(item.rate)}", "pair", money(item.amount)),
			]
		)
		if item.get("batch_no") or item.get("serial_no"):
			rows.append(
				line(" · ".join(x for x in (item.get("batch_no"), item.get("serial_no")) if x), "small")
			)
	rows.append(line("", "rule"))
	for label, amount in (
		("خصم / Discount", invoice.discount_amount),
		("ضريبة / Tax", invoice.total_taxes_and_charges),
		("تقريب / Rounding", invoice.rounding_adjustment),
		("الولاء / Loyalty", invoice.get("loyalty_amount")),
	):
		if amount:
			rows.append(line(label, "pair", money(amount)))
	rows.append(line("الإجمالي / Total", "total", f"{money(total)} {invoice.currency}"))
	rows.extend(
		line(row.mode_of_payment, "pair", money(row.amount)) for row in invoice.payments if row.amount
	)
	for label, amount in (
		("الباقي / Change", invoice.change_amount),
		("المستحق / Due", invoice.outstanding_amount),
	):
		if amount:
			rows.append(line(label, "pair", money(amount)))
	return slip(invoice.name, store, rows, f"invoice:{invoice.name}")


def kitchen(values):
	if not usb_device(values["print_device"]):
		frappe.get_doc(values).insert(ignore_permissions=True)
		return
	if getattr(frappe.local, "request", None):
		frappe.response.setdefault("rms_local_slips", []).append(
			slip(
				values["document_name"],
				values["store"],
				kitchen_lines(frappe._dict(values)),
				values["idempotency_key"],
			)
		)


def order_checks(order, checks=None, *, include_guests=True):
	from rms.api import pos
	from rms.api.thermal_print import settings
	from rms.print_queue import key

	if getattr(order, "status", None) not in (
		"Confirmed",
		"In Preparation",
		"Ready",
	) or pos.has_unconfirmed_items(order):
		return
	profile = frappe.db.get_value("Cashier Session", order.cashier_session, "pos_profile")
	config = settings(profile)
	if not config or not config.local_usb or not pos.get_pos_capabilities().get("can_reprint_receipts"):
		return
	user = frappe.session.user
	if user != "Administrator" and not ({"System Manager", "POS Manager"} & set(frappe.get_roles(user))):
		if not frappe.db.exists(
			"Cashier Session",
			{
				"name": order.cashier_session,
				"user": user,
				"status": ["in", ["Open", "Closing"]],
			},
		):
			return
	names = ["", *(row.name for row in order.get("guest_checks") or [])] if include_guests else [""]
	content = {}
	for guest in names:
		rows = pos._open_check(order.name, guest or None, thermal_rows=True, checks=checks, order=order)
		content[guest] = slip(order.name, order.store, rows, key("check", order.name, guest, rows))
	return content
