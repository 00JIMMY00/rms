"""Cash movements initiated from the retail register."""

import frappe
from frappe import _
from frappe.utils import nowdate

from rms import expenses, treasury
from rms.api import retail_credit


def deposit_options(session):
	if not (
		expenses._can_post_expense_directly(frappe.session.user)
		and all(frappe.has_permission("Payment Entry", p) for p in ("create", "submit"))
	):
		return {}
	drawer = treasury.session_treasury(session)
	if drawer:
		safe = frappe.db.get_value("Treasury", drawer.main_safe, "cash_account")
		return {r.mode_of_payment: [safe] for r in session.payments if treasury.is_cash(r.mode_of_payment)}
	company = frappe.get_cached_value("Store", session.store, "company")
	currency = frappe.get_cached_value("Company", company, "default_currency")
	accounts = frappe.get_list(
		"Account",
		filters=dict(
			company=company,
			account_currency=currency,
			account_type=["in", ["Cash", "Bank"]],
			root_type="Asset",
			disabled=0,
			is_group=0,
		),
		pluck="name",
		limit_page_length=0,
	)
	tender_accounts = dict(
		frappe.get_all(
			"Mode of Payment Account",
			filters={
				"parenttype": "Mode of Payment",
				"parent": ["in", [r.mode_of_payment for r in session.payments]],
				"company": company,
			},
			fields=["parent", "default_account"],
			as_list=True,
		)
	)
	destinations = [account for account in accounts if account not in tender_accounts.values()]
	methods = {
		r.mode_of_payment: destinations
		for r in session.payments
		if tender_accounts.get(r.mode_of_payment)
		and frappe.get_cached_value("Mode of Payment", r.mode_of_payment, "type") == "Cash"
	}
	return methods


@frappe.whitelist(methods=["POST"])
def move(session_name, kind, target, amount, method, request_id, note=None):
	session = expenses._get_open_expense_session(lock=True)
	if session.name != session_name:
		frappe.throw(_("The cashier session has changed."))
	key = retail_credit.operation_id(request_id)
	value = retail_credit.money(amount)
	if value <= 0 or kind not in ("Till Deposit", "Till Expense"):
		frappe.throw(_("Choose a cash movement and a positive amount."))
	signature = retail_credit.fingerprint([session.name, kind, target, str(value.normalize()), method, note])
	existing = frappe.db.get_value(
		"Retail Settlement", key, ["fingerprint", "source_name"], as_dict=True, for_update=True
	)
	if existing:
		if existing.fingerprint != signature:
			frappe.throw(_("This transaction ID was already used."))
		return dict(
			name=existing.source_name,
			requires_approval=kind == "Till Expense"
			and frappe.db.get_value("Shift Expense", existing.source_name, "status") == "Pending Approval",
		)
	company = frappe.get_cached_value("Store", session.store, "company")
	if kind == "Till Expense":
		result = expenses.create_shift_expense(target, float(value), method, note)
	else:
		if target not in deposit_options(session).get(method, []):
			frappe.throw(_("Choose a permitted destination account and cash tender."), frappe.PermissionError)
		session.update_expected_amounts()
		expected = next(r.expected_amount for r in session.payments if r.mode_of_payment == method)
		if float(value) > expected:
			frappe.throw(_("The deposit exceeds the expected cash in this till."))
		payment = frappe.get_doc(
			dict(
				doctype="Payment Entry",
				payment_type="Internal Transfer",
				company=company,
				posting_date=nowdate(),
				paid_from=expenses._get_expense_payment_account(company, method, session),
				paid_to=target,
				paid_amount=float(value),
				received_amount=float(value),
				mode_of_payment=method,
				reference_no=key,
				reference_date=nowdate(),
				custom_remarks=1,
				remarks=note or _("Till deposit from {0}").format(session.name),
			)
		)
		payment.insert()
		payment.submit()
		result = dict(name=payment.name, requires_approval=False)
	frappe.get_doc(
		dict(
			doctype="Retail Settlement",
			request_id=key,
			fingerprint=signature,
			store=session.store,
			cashier_session=session.name,
			source_type=kind,
			source_name=result["name"],
			mode_of_payment=method,
			currency=frappe.get_cached_value("Company", company, "default_currency"),
			amount=float(value),
		)
	).insert(ignore_permissions=True)
	return result
