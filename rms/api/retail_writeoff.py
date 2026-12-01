"""Settle a small POS receivable using an audited, non-cash Journal Entry."""

import frappe
from frappe import _
from frappe.utils import nowdate

from rms.api import pos
from rms.api.retail_credit import fingerprint, money, operation_id, settlement_context


def permitted_limit(profile):
	if not frappe.db.get_value(
		"POS User", {"user": frappe.session.user, "enabled": 1}, "can_write_off_residual"
	):
		return 0
	if not all(frappe.has_permission("Journal Entry", p) for p in ("create", "submit")):
		return 0
	if not profile.write_off_account or not profile.write_off_cost_center:
		return 0
	return max(0, profile.write_off_limit or 0)


def eligible_invoices(session, invoices, limit):
	names = [r.name for r in invoices if 0 < r.outstanding_amount <= limit]
	if not names:
		return []
	result = []
	for ref in frappe.get_all(
		"POS Invoice",
		filters={
			"docstatus": 1,
			"is_return": 0,
			"outstanding_amount": [">", 0],
			"consolidated_invoice": ["in", names],
		},
		fields=["name", "consolidated_invoice"],
	):
		order = pos.get_pos_order_for_invoice(ref.name, ["store", "restaurant_brand", "order_type"])
		if (
			order
			and order.store == session.store
			and pos.is_pos_scope_allowed("brand", order.restaurant_brand)
			and pos.is_pos_scope_allowed("order_type", order.order_type)
		):
			result.append(ref.consolidated_invoice)
	return result


@frappe.whitelist(methods=["POST"])
def post(store: str, customer: str, invoice: str, amount, reason: str, request_id: str):
	company, currency, shift = settlement_context(store, customer)
	session = frappe.get_doc("Cashier Session", shift.name, for_update=True)
	profile = frappe.get_doc("POS Profile", session.pos_profile)
	limit = permitted_limit(profile)
	if session.status != "Open" or not limit:
		frappe.throw(_("Your active till does not allow write-offs."), frappe.PermissionError)
	reason = reason.strip()
	value = money(amount)
	if not reason or len(reason) > 140 or value <= 0 or value > money(limit):
		frappe.throw(_("Enter a reason and a balance within the POS Profile write-off limit."))
	key = operation_id(request_id)
	signature = fingerprint(["Write Off", session.name, customer, invoice, format(value, ".2f"), reason])
	prior = frappe.db.get_value(
		"Retail Settlement", key, ["owner", "fingerprint", "source_name"], as_dict=True, for_update=True
	)
	if prior:
		if prior.owner != frappe.session.user or prior.fingerprint != signature:
			frappe.throw(_("This transaction ID belongs to another settlement."))
		return {"document": prior.source_name}
	doc = frappe.get_doc("Sales Invoice", invoice, for_update=True)
	doc.check_permission("read")
	if (
		doc.docstatus != 1
		or doc.is_return
		or doc.company != company
		or doc.customer != customer
		or doc.currency != currency
		or doc.party_account_currency != currency
		or money(doc.outstanding_amount) != value
		or invoice not in eligible_invoices(session, [doc], limit)
	):
		frappe.throw(_("Refresh the account and choose an eligible invoice's full remaining balance."))
	journal = frappe.get_doc(
		{
			"doctype": "Journal Entry",
			"voucher_type": "Write Off Entry",
			"company": company,
			"posting_date": nowdate(),
			"user_remark": _("Retail write-off for {0}: {1}").format(invoice, reason),
			"accounts": [
				dict(
					account=profile.write_off_account,
					cost_center=profile.write_off_cost_center,
					debit_in_account_currency=float(value),
				),
				dict(
					account=doc.debit_to,
					party_type="Customer",
					party=customer,
					reference_type="Sales Invoice",
					reference_name=invoice,
					credit_in_account_currency=float(value),
				),
			],
		}
	)
	journal.insert()
	journal.submit()
	if money(frappe.db.get_value("Sales Invoice", invoice, "outstanding_amount")):
		frappe.throw(_("The journal did not clear the expected invoice balance."))
	frappe.get_doc(
		dict(
			doctype="Retail Settlement",
			request_id=key,
			fingerprint=signature,
			store=store,
			cashier_session=session.name,
			customer=customer,
			source_type="Write Off",
			source_name=journal.name,
			amount=float(value),
			currency=currency,
			allocations=frappe.as_json({invoice: float(value)}),
		)
	).insert(ignore_permissions=True)
	return {"document": journal.name}
