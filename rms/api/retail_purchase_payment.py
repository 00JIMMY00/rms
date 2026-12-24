"""Receive stock and allocate supplier payments in one register transaction."""

from decimal import Decimal, InvalidOperation
from uuid import UUID

import frappe
from frappe import _
from frappe.utils import cstr, flt, nowdate

from rms.api import pos, retail_documents as documents
from rms.api.retail_register import current_session
from rms.reservation_payments import DEPOSIT_METHOD


def tender_options(store):
	session = pos.get_user_session(store.name)
	if not session or session.status != "Open" or not pos.get_pos_capabilities().get("can_payout"):
		return [], []
	if not all(frappe.has_permission("Payment Entry", action) for action in ("create", "submit")):
		return [], []
	pos_user = pos.get_active_pos_user(frappe.session.user)
	selected = set(frappe.get_all(
		"POS User Purchase Method",
		filters={"parent": pos_user, "parenttype": "POS User", "parentfield": "purchase_payment_methods"},
		pluck="mode_of_payment",
	))
	methods = [
		row.mode_of_payment for row in session.payments
		if row.mode_of_payment != DEPOSIT_METHOD and (not selected or row.mode_of_payment in selected)
	]
	if not methods:
		return [], []
	rows = frappe.db.sql(
		"""select distinct m.name, a.account_type from `tabMode of Payment` m
		join `tabMode of Payment Account` ma on ma.parent=m.name and ma.parenttype='Mode of Payment'
		join tabAccount a on a.name=ma.default_account
		join tabCompany c on c.name=a.company
		where m.name in %(methods)s and m.enabled=1 and ma.company=%(company)s and a.company=ma.company
		and a.is_group=0 and a.disabled=0 and a.root_type='Asset' and a.account_type in ('Bank','Cash')
		and a.account_currency=c.default_currency""",
		{"methods": methods, "company": store.company},
	)
	accounts = dict(rows)
	return [m for m in methods if m in accounts], [m for m in methods if accounts.get(m) == "Bank"]


def money(value):
	try:
		amount = Decimal(str(value))
		if amount.is_finite():
			return amount
	except InvalidOperation:
		pass
	frappe.throw(_("Enter a valid payment amount."))


def clean_payments(store, payments):
	rows = frappe.parse_json(payments)
	if not isinstance(rows, list):
		frappe.throw(_("Choose the supplier payment methods."))
	if not rows:
		return []
	pos.require_pos_action("can_payout")
	allowed, banks = tender_options(frappe.get_cached_doc("Store", store))
	seen, result = set(), []
	for row in rows:
		mode = row.get("mode_of_payment") if isinstance(row, dict) else None
		if mode not in allowed or mode in seen:
			frappe.throw(_("Select each available register payment method only once."))
		seen.add(mode)
		amount = money(row.get("amount"))
		if amount <= 0:
			frappe.throw(_("Enter a positive amount for each supplier payment."))
		reference = cstr(row.get("reference")).strip()
		if (mode in banks and not reference) or len(reference) > 140:
			frappe.throw(_("Enter a valid payment reference for {0}.").format(mode))
		result.append((mode, amount, reference))
	return result


def post(store, party, items, date, request_id, payments, source_name, reference, expected_total):
	session, key = documents._begin(store, "Purchase Invoice", request_id)
	items = frappe.parse_json(items)

	def prepare():
		if source_name:
			return documents.convert(
				store,
				"Material Request",
				source_name,
				"Purchase Invoice",
				request_id,
				party,
				items,
				date,
				reference,
			)
		return documents.create(store, "Purchase Invoice", party, items, date, request_id, reference)

	return _transaction(
		session,
		key,
		prepare,
		payments,
		expected_total,
		["new", store, party, items, date, source_name, reference],
	)


def post_existing(store, name, modified, payments, request_id, expected_total):
	pos.require_pos_action("can_use_retail_documents")
	session = current_session(store)
	if frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("The shift has closed."))
	try:
		key = f"{session.name}:{UUID(cstr(request_id)).hex}"
	except ValueError:
		frappe.throw(_("Invalid document request ID."))
	return _transaction(
		session, key, lambda: name, payments, expected_total, ["draft", name, modified], modified
	)


def _transaction(session, key, prepare, payments, expected_total, payload, modified=None):
	frappe.has_permission("Purchase Invoice", "submit", throw=True)
	rows = clean_payments(session.store, payments)
	digest = documents._fingerprint([payload, rows, expected_total])
	receipt = "Purchase posting " + documents._fingerprint(key)
	prior = frappe.db.get_value(
		"Integration Request", receipt, ["data", "reference_docname"], as_dict=True, for_update=True
	)
	if prior:
		if prior.data != digest:
			frappe.throw(_("This purchase posting request has different details."))
		invoice = frappe.get_doc("Purchase Invoice", prior.reference_docname)
		invoice.check_permission("read")
		return invoice.name
	frappe.db.savepoint("retail_purchase_post")
	try:
		doc = frappe.get_doc("Purchase Invoice", prepare(), for_update=True)
		doc.check_permission("read")
		doc.check_permission("submit")
		store = frappe.get_cached_doc("Store", session.store)
		if doc.rms_document_store != session.store or doc.company != store.company:
			frappe.throw(_("Invoice outside this store."), frappe.PermissionError)
		if doc.docstatus != 0 or (modified is not None and str(doc.modified) != modified):
			frappe.throw(_("This draft has changed. Refresh it before posting."))
		if not doc.update_stock or doc.is_return or doc.is_paid:
			frappe.throw(_("Select a stock-receiving purchase invoice draft."))
		total = money(doc.rounded_total or doc.grand_total)
		if expected_total is not None and money(expected_total) != total:
			frappe.throw(_("The invoice total changed. Review it before posting."))
		paid = sum((r[1] for r in rows), Decimal(0))
		precision = doc.precision("grand_total")
		if any(money(flt(amount, precision)) != amount for _, amount, _ in rows) or paid > total:
			frappe.throw(_("Review the payment amounts. The paid amount cannot exceed the invoice total."))
		if rows and doc.currency != frappe.get_cached_value("Company", doc.company, "default_currency"):
			frappe.throw(_("Register supplier payments require a company-currency invoice."))
		documents.submit(session.store, doc.doctype, doc.name, str(doc.modified))
		for mode, amount, reference in rows:
			_pay(doc, session, mode, amount, reference)
		event = frappe.get_doc(
			dict(
				doctype="Integration Request",
				integration_request_service="Retail purchase posting",
				reference_doctype=doc.doctype,
				reference_docname=doc.name,
				status="Completed",
				data=digest,
			)
		)
		event.flags._name = receipt
		event.insert(ignore_permissions=True)
		return doc.name
	except Exception:
		frappe.db.rollback(save_point="retail_purchase_post")
		raise


def _pay(doc, session, mode, amount, reference):
	from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
	from rms.expenses import _get_expense_payment_account

	account = _get_expense_payment_account(doc.company, mode, session)
	entry = get_payment_entry(doc.doctype, doc.name, bank_account=account)
	if entry.paid_to_account_currency != doc.currency or entry.paid_from_account_currency != doc.currency:
		frappe.throw(_("Select a supplier payable account in the register currency."))
	entry.update(
		dict(
			mode_of_payment=mode,
			paid_amount=float(amount),
			received_amount=float(amount),
			rms_document_session=session.name,
			rms_document_store=session.store,
			rms_source_type=doc.doctype,
			rms_source_name=doc.name,
			reference_no=reference,
			reference_date=nowdate(),
		)
	)
	left = amount
	for row in list(entry.references):
		allocation = min(left, money(row.outstanding_amount), money(row.allocated_amount))
		if allocation > 0:
			row.allocated_amount = float(allocation)
			left -= allocation
		else:
			entry.remove(row)
	if left:
		frappe.throw(_("The supplier's outstanding balance has changed. Review the purchase."))
	entry.set("deductions", [])
	entry.set_amounts()
	entry.insert()
	entry.submit()
