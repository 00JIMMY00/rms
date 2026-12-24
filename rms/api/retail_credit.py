"""Posting and allocating customer receivables in the retail register."""

import hashlib
import json
from collections import defaultdict
from decimal import Decimal, InvalidOperation
from uuid import UUID

import frappe
from frappe import _
from frappe.utils import flt, getdate, nowdate

from rms.api import pos


def money(value):
	try:
		result = Decimal(str(value))
		if (
			not result.is_finite()
			or abs(result) > Decimal("90071992547409.91")
			or result != result.quantize(Decimal(".01"))
		):
			raise ValueError
	except (InvalidOperation, ValueError, TypeError):
		frappe.throw(_("Enter a currency amount with up to two decimals."))
	return result


def operation_id(value):
	try:
		return str(UUID(value))
	except (ValueError, AttributeError, TypeError):
		frappe.throw(_("A valid transaction ID is required."))


def fingerprint(data):
	return hashlib.sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()


def validate_credit_sale(order, rows, due, due_date):
	from erpnext.selling.doctype.customer.customer import check_credit_limit

	session = frappe.get_doc("Cashier Session", order.cashier_session, for_update=True)
	profile = frappe.get_doc("POS Profile", session.pos_profile)
	if session.status != "Open" or session.user != frappe.session.user or not profile.allow_partial_payment:
		frappe.throw(_("Partial payment must be enabled on your open POS Profile."))
	if profile.currency != frappe.get_cached_value("Company", profile.company, "default_currency"):
		frappe.throw(_("Use the company currency for an on-account sale."))
	if not order.customer or order.customer == profile.customer:
		frappe.throw(_("Select a named customer for an on-account sale."))
	customer = frappe.get_doc("Customer", order.customer, for_update=True)
	customer.check_permission("read")
	if customer.disabled or customer.is_frozen:
		frappe.throw(_("This customer cannot buy on account."))
	if not isinstance(due_date, str) or str(getdate(due_date)) != due_date or due_date < nowdate():
		frappe.throw(_("Choose a due date on or after today."))
	received = sum(money(row.get("amount")) for row in rows)
	balance = money(due) - received
	if balance <= 0 or any(money(row.get("amount")) <= 0 for row in rows):
		frappe.throw(_("An on-account sale must have a positive unpaid balance and valid tenders."))
	check_credit_limit(customer.name, profile.company, extra_amount=float(balance))
	return float(balance)


def preserve_receivable_terms(invoice, method=None):
	"""ERPNext defaults consolidated POS due dates to the posting date during validation."""
	if not invoice.is_consolidated or invoice.is_return:
		return
	sources = {row.pos_invoice for row in invoice.items}
	if len(sources) == 1 and None not in sources:
		source = frappe.db.get_value(
			"POS Invoice", sources.pop(), ["outstanding_amount", "due_date"], as_dict=True
		)
		if source and flt(source.outstanding_amount) > 0 and source.due_date:
			invoice.due_date = source.due_date


def post_individual_invoice(invoice):
	"""Use the native merge controller, inside the caller's transaction (no closing job/commit)."""
	if invoice.consolidated_invoice:
		return frappe.get_doc("Sales Invoice", invoice.consolidated_invoice, for_update=True)
	merge = frappe.get_doc(
		{
			"doctype": "POS Invoice Merge Log",
			"merge_invoices_based_on": "Customer",
			"company": invoice.company,
			"customer": invoice.customer,
			"posting_date": invoice.posting_date,
			"posting_time": invoice.posting_time,
			"pos_invoices": [
				{
					"pos_invoice": invoice.name,
					"customer": invoice.customer,
					"posting_date": invoice.posting_date,
					"posting_time": invoice.posting_time,
					"grand_total": invoice.grand_total,
				}
			],
		}
	)
	merge.insert(ignore_permissions=True)
	merge.submit()
	return frappe.get_doc(
		"Sales Invoice", merge.consolidated_credit_note if invoice.is_return else merge.consolidated_invoice
	)


def settlement_context(store, customer):
	pos.require_pos_action("can_checkout")
	scope = pos.assert_store_access(store)
	session = pos.get_user_session(store)
	if not session or session.status != "Open":
		frappe.throw(_("Open a cashier session to settle customer accounts."))
	doc = pos._get_pos_customer(customer)
	doc.check_permission("read")
	if customer == frappe.get_cached_value("POS Profile", session.pos_profile, "customer"):
		frappe.throw(_("Select a named customer to settle an account."))
	return scope.company, frappe.get_cached_value("Company", scope.company, "default_currency"), session


@frappe.whitelist()
def balances(store: str, customer: str):
	company, currency, session = settlement_context(store, customer)
	scope = {
		"company": company,
		"customer": customer,
		"docstatus": 1,
		"party_account_currency": currency,
		"currency": currency,
	}
	fields = ["name", "outstanding_amount", "due_date", "debit_to"]
	invoices = frappe.get_list(
		"Sales Invoice",
		filters={**scope, "outstanding_amount": [">", 0]},
		fields=fields,
		order_by="due_date, name",
		limit_page_length=0,
	)
	credits = frappe.get_list(
		"Sales Invoice",
		filters={**scope, "is_return": 1, "outstanding_amount": ["<", 0]},
		fields=fields,
		order_by="posting_date, name",
		limit_page_length=0,
	)
	advances = (
		frappe.get_list(
			"Payment Entry",
			filters={
				"company": company,
				"party_type": "Customer",
				"party": customer,
				"payment_type": "Receive",
				"docstatus": 1,
				"paid_from_account_currency": currency,
				"unallocated_amount": [">", 0],
			},
			fields=["name", "unallocated_amount"],
			order_by="posting_date, name",
			limit_page_length=0,
		)
		if frappe.has_permission("Payment Entry")
		else []
	)
	from rms.api.retail_writeoff import eligible_invoices, permitted_limit

	write_off_limit = permitted_limit(frappe.get_doc("POS Profile", session.pos_profile))
	return {
		"currency": currency,
		"invoices": invoices,
		"write_off_limit": write_off_limit,
		"write_off_invoices": eligible_invoices(session, invoices, write_off_limit),
		"credits": credits,
		"advances": advances,
		"methods": [
			r.mode_of_payment
			for r in session.payments
			if frappe.get_cached_value("Mode of Payment", r.mode_of_payment, "type") in ("Cash", "Bank")
		],
		"can_receive": frappe.has_permission("Payment Entry", "create")
		and frappe.has_permission("Payment Entry", "submit"),
		"can_reconcile": frappe.has_permission("Payment Reconciliation", "write"),
	}


def reconcile(source_type, source_name, invoices, allocations):
	"""Reconcile exactly the requested amounts using ERPNext's native allocation and posting logic."""
	first = invoices[0]
	rec = frappe.new_doc("Payment Reconciliation")
	rec.update(
		{
			"company": first.company,
			"party_type": "Customer",
			"party": first.customer,
			"receivable_payable_account": first.debit_to,
			"payment_name": source_name,
			"invoice_limit": 0,
			"payment_limit": 0,
		}
	)
	if source_type == "Payment Entry":
		from erpnext.accounts.party import get_party_account

		accounts = get_party_account("Customer", first.customer, first.company, include_advance=True)
		if len(accounts) > 1:
			rec.default_advance_account = accounts[1]
	rec.get_unreconciled_entries()
	source = next(
		(
			row
			for row in rec.payments
			if row.reference_type == source_type
			and row.reference_name == source_name
			and not row.reference_row
		),
		None,
	)
	if not source or money(source.amount) < sum(allocations.values()):
		frappe.throw(_("The selected credit or advance is no longer available for this account."))
	targets = []
	for doc in invoices:
		row = next(
			(r for r in rec.invoices if r.invoice_type == "Sales Invoice" and r.invoice_number == doc.name),
			None,
		)
		if not row or money(row.outstanding_amount) < allocations[doc.name]:
			frappe.throw(_("The invoice balance changed. Refresh the account."))
		targets.append({**row.as_dict(), "outstanding_amount": float(allocations[doc.name])})
	rec.allocate_entries({"payments": [source.as_dict()], "invoices": targets})
	if len(rec.allocation) != len(targets):
		frappe.throw(_("ERPNext could not allocate every selected invoice."))
	rec.reconcile()


@frappe.whitelist(methods=["POST"])
def settle(
	store: str,
	customer: str,
	request_id: str,
	allocations: dict,
	source_type: str,
	amount,
	mode_of_payment: str = "",
	source_name: str = "",
	reference: str = "",
):
	company, currency, session = settlement_context(store, customer)
	key = operation_id(request_id)
	if (
		source_type not in ("Receipt", "Sales Invoice", "Payment Entry")
		or not isinstance(allocations, dict)
		or not allocations
	):
		frappe.throw(_("Choose a settlement source and at least one invoice."))
	amounts = {name: money(value) for name, value in allocations.items()}
	received = money(amount)
	applied = sum(amounts.values())
	if min(amounts.values()) <= 0 or received < applied or (source_type != "Receipt" and applied != received):
		frappe.throw(_("Check the received amount and the allocations."))
	if source_type == "Receipt":
		for permission in ("create", "submit"):
			frappe.has_permission("Payment Entry", permission, throw=True)
	else:
		frappe.has_permission("Payment Reconciliation", "write", throw=True)
	session = frappe.get_doc("Cashier Session", session.name, for_update=True)
	if session.status != "Open":
		frappe.throw(_("The cashier session has closed."))
	frappe.get_doc("Customer", customer, for_update=True)
	signature = fingerprint(
		[store, customer, amounts, source_type, received, mode_of_payment, source_name, reference]
	)
	existing = frappe.db.get_value(
		"Retail Settlement", key, ["owner", "fingerprint", "source_name"], as_dict=True, for_update=True
	)
	if existing:
		if existing.owner != frappe.session.user or existing.fingerprint != signature:
			frappe.throw(_("This transaction ID was used for a different settlement."))
		return {"name": key, "document": existing.source_name}
	docs = []
	for name in sorted(amounts):
		invoice = frappe.get_doc("Sales Invoice", name, for_update=True)
		invoice.check_permission("read")
		if (
			invoice.docstatus != 1
			or invoice.company != company
			or invoice.customer != customer
			or invoice.party_account_currency != currency
			or invoice.currency != currency
			or amounts[name] > money(invoice.outstanding_amount)
		):
			frappe.throw(_("Allocation exceeds the available invoice balance in this customer account."))
		docs.append(invoice)
	if len({doc.debit_to for doc in docs}) != 1:
		frappe.throw(_("Select invoices with the same receivable account."))
	if source_type == "Receipt":
		from rms.expenses import _get_expense_payment_account

		if mode_of_payment not in {r.mode_of_payment for r in session.payments} or frappe.get_cached_value(
			"Mode of Payment", mode_of_payment, "type"
		) not in ("Cash", "Bank"):
			frappe.throw(_("Choose a payment method from the open cashier session."))
		bank = _get_expense_payment_account(company, mode_of_payment, session)
		payment = frappe.get_doc(
			{
				"doctype": "Payment Entry",
				"payment_type": "Receive",
				"company": company,
				"posting_date": nowdate(),
				"party_type": "Customer",
				"party": customer,
				"paid_from": docs[0].debit_to,
				"paid_to": bank,
				"paid_amount": float(received),
				"received_amount": float(received),
				"mode_of_payment": mode_of_payment,
				"reference_no": reference or key,
				"reference_date": nowdate(),
				"references": [
					{
						"reference_doctype": "Sales Invoice",
						"reference_name": d.name,
						"allocated_amount": float(amounts[d.name]),
					}
					for d in docs
				],
			}
		)
		payment.insert()
		payment.submit()
		source_name = payment.name
	else:
		source = frappe.get_doc(source_type, source_name, for_update=True)
		source.check_permission("read")
		if (
			source.company != company
			or source.docstatus != 1
			or (
				(
					source_type == "Sales Invoice"
					and (
						source.customer != customer
						or not source.is_return
						or source.party_account_currency != currency
						or source.currency != currency
						or source.debit_to != docs[0].debit_to
					)
				)
				or (
					source_type == "Payment Entry"
					and (
						source.party_type != "Customer"
						or source.party != customer
						or source.payment_type != "Receive"
						or source.paid_from_account_currency != currency
					)
				)
			)
		):
			frappe.throw(_("Choose credit belonging to this customer and company."))
		reconcile(source_type, source_name, docs, amounts)
	for doc in docs:
		actual = frappe.db.get_value("Sales Invoice", doc.name, "outstanding_amount")
		if money(actual) != money(doc.outstanding_amount) - amounts[doc.name]:
			frappe.throw(_("The posted allocation differs from the requested amount. Refresh the account."))
	event = frappe.get_doc(
		{
			"doctype": "Retail Settlement",
			"request_id": key,
			"fingerprint": signature,
			"store": store,
			"cashier_session": session.name,
			"customer": customer,
			"source_type": source_type,
			"source_name": source_name,
			"amount": float(received),
			"mode_of_payment": mode_of_payment if source_type == "Receipt" else None,
			"currency": currency,
			"allocations": frappe.as_json(allocations),
		}
	)
	event.insert(ignore_permissions=True)
	return {"name": event.name, "document": source_name}


def shift_receipts(session):
	"""Signed tender movements from submitted receipts and till transfers."""
	return frappe.db.sql(
		"""
		select pe.name, case when s.source_type='Till Deposit' then pe.paid_to else pe.party end as party,
			pe.creation, pe.mode_of_payment, case when s.source_type='Till Deposit' then -pe.paid_amount else pe.received_amount end as amount
		from `tabRetail Settlement` s join `tabPayment Entry` pe on pe.name = s.source_name
		where s.cashier_session=%s and s.source_type in ('Receipt','Till Deposit') and pe.docstatus=1
		union all
		select pe.name, pe.party, pe.creation, pe.mode_of_payment,
			case when pe.payment_type='Pay' then -pe.paid_amount else pe.received_amount end as amount
		from `tabPayment Entry` pe where pe.rms_document_session=%s and pe.docstatus=1
	""",
		(session, session),
		as_dict=True,
	)


def refundable_tenders(source, profile, exclude_return=None):
	"""Net money actually collected by method, less submitted and reserved refunds."""
	allowed = {r.mode_of_payment for r in profile.payments if r.allow_in_returns}
	funds = defaultdict(Decimal)
	rows = [{"mode_of_payment": r.mode_of_payment, "amount": r.amount} for r in source.payments]
	cash = {r.mode_of_payment for r in source.payments if r.type == "Cash"}
	for row in pos.allocate_change_to_order_payments(rows, source.change_amount, cash):
		funds[row["mode_of_payment"]] += money(flt(row["amount"], 2))
	if source.outstanding_amount and source.consolidated_invoice:
		for method, amount in frappe.db.sql(
			"""
			select pe.mode_of_payment, sum(ref.allocated_amount)
			from `tabPayment Entry Reference` ref join `tabPayment Entry` pe on pe.name=ref.parent
			where pe.docstatus=1 and pe.payment_type='Receive' and pe.party_type='Customer'
			  and pe.party=%s and pe.company=%s and ref.reference_doctype='Sales Invoice'
			  and ref.reference_name=%s group by pe.mode_of_payment
		""",
			(source.customer, source.company, source.consolidated_invoice),
		):
			funds[method] += money(amount)
	for method, amount in frappe.db.sql(
		"""
		select p.mode_of_payment, sum(p.amount)
		from `tabPOS Return Payment` p join `tabPOS Return` r on r.name=p.parent
		where r.source_pos_invoice=%s and r.name!=%s and r.status in ('Pending Approval','Approved')
		group by p.mode_of_payment
	""",
		(source.name, exclude_return or ""),
	):
		funds[method] -= money(amount)
	for method, amount in frappe.db.sql(
		"""
		select p.mode_of_payment, sum(p.amount)
		from `tabSales Invoice Payment` p join `tabPOS Invoice` i on i.name=p.parent
		where p.parenttype='POS Invoice' and i.docstatus=1 and i.is_return=1 and i.return_against=%s
		  and not exists (select 1 from `tabPOS Return` r where r.return_pos_invoice=i.name and r.status='Approved')
		group by p.mode_of_payment
	""",
		source.name,
	):
		funds[method] -= abs(money(amount))
	return {method: value for method, value in funds.items() if value > 0 and method in allowed}


def plan_refund(tenders, amount, preferred=None):
	left = money(amount)
	result = []
	for name in sorted(tenders, key=lambda name: name != preferred):
		part = min(left, tenders[name])
		if part:
			result.append({"mode_of_payment": name, "amount": float(part)})
			left -= part
	if left:
		frappe.throw(_("This return exceeds the eligible tender receipts. Choose customer credit."))
	return result


def invoice_write_off(invoice, customer):
	return frappe.db.sql(
		"""
			select coalesce(sum(j.credit_in_account_currency), 0)
			from `tabJournal Entry Account` j join `tabRetail Settlement` s on s.source_name=j.parent
			where s.source_type='Write Off' and j.docstatus=1 and j.reference_type='Sales Invoice'
				and j.reference_name=%s and j.party_type='Customer' and j.party=%s
		""",
		(invoice, customer),
	)[0][0]


def return_split(source, profile, total, outcome="Refund", exclude_return=None):
	if outcome not in ("Refund", "Customer Credit"):
		frappe.throw(_("Choose a valid return outcome."))
	from rms.api.retail_loyalty import return_share
	loyalty = return_share(source, total)
	value = money(flt(total, 2)) - money(loyalty.value)
	debt = Decimal(0)
	if source.outstanding_amount and not source.is_return:
		if not source.consolidated_invoice:
			frappe.throw(_("Post the source receivable before returning an on-account sale."))
		sale = frappe.get_doc("Sales Invoice", source.consolidated_invoice, for_update=True)
		if (
			sale.customer != source.customer
			or sale.docstatus != 1
			or sale.currency != sale.party_account_currency
		):
			frappe.throw(_("Review the posted receivable for this customer."))
		# A written-off residual is neither a receipt nor spendable customer credit.
		written_off = invoice_write_off(sale.name, source.customer)
		if written_off:
			previous = frappe.db.sql(
				"""
				select coalesce(sum(refund_total), 0) from `tabPOS Return`
				where source_pos_invoice=%s and name!=%s and status in ('Pending Approval','Approved')
			""",
				(source.name, exclude_return or ""),
			)[0][0]
			payable = source.rounded_total if source.rounded_total is not None else source.grand_total
			if value + money(previous) + money(written_off) > money(payable):
				frappe.throw(
					_(
						"This return includes a written-off balance. Reverse the write-off journal before returning that amount."
					)
				)
		debt = min(value, max(Decimal(0), money(sale.outstanding_amount)))
	credit = value - debt if outcome == "Customer Credit" else Decimal(0)
	if outcome == "Customer Credit" or debt:
		if not profile.allow_partial_payment or source.customer in (
			profile.customer,
			frappe.get_cached_value("POS Profile", source.pos_profile, "customer"),
		):
			frappe.throw(
				_("Customer credit requires a named customer and a profile allowing partial payment.")
			)
		if source.currency != frappe.get_cached_value("Company", source.company, "default_currency"):
			frappe.throw(_("Use the company currency for customer credit."))
	return {
		"receivable_reduction": float(debt),
		"customer_credit": float(credit),
		"refund_payment": float(value - debt - credit),
		"loyalty_value": loyalty.value,
		"loyalty_points": loyalty.points,
	}


def post_return_balance(ret, invoice):
	"""Keep the unused portion as an open ERPNext credit note and settle debt first."""
	source = frappe.get_doc("POS Invoice", ret.source_pos_invoice, for_update=True)
	sale = post_individual_invoice(source)
	note = post_individual_invoice(invoice)
	expected = money(ret.receivable_reduction) + money(ret.customer_credit)
	if note.customer != source.customer or money(note.outstanding_amount) != -expected:
		frappe.throw(_("ERPNext credit note balance differs from the return."))
	if ret.receivable_reduction:
		target = money(sale.outstanding_amount) - money(ret.receivable_reduction)
		reconcile("Sales Invoice", note.name, [sale], {sale.name: money(ret.receivable_reduction)})
		if money(frappe.db.get_value("Sales Invoice", sale.name, "outstanding_amount")) != target:
			frappe.throw(_("The invoice balance differs from the approved return."))
	if money(frappe.db.get_value("Sales Invoice", note.name, "outstanding_amount")) != -money(
		ret.customer_credit
	):
		frappe.throw(_("The posted customer credit differs from the return."))


def include_preposted_sales_in_closing(closing, session):
	"""Early-posted sales belong in shift totals but must never enter the merge queue again."""
	invoices = frappe.db.sql(
		"""
		select i.name, i.base_grand_total as grand_total, i.base_net_total as net_total, i.total_qty
		from `tabPOS Invoice` i
		join (
			select name as invoice from `tabPOS Invoice` where rms_retail_session=%(session)s
			union
			select pos_invoice as invoice from `tabPOS Order` where cashier_session=%(session)s
			union
			select g.pos_invoice from `tabPOS Order Guest Check` g join `tabPOS Order` o on g.parent=o.name
			where o.cashier_session=%(session)s
			union
			select return_pos_invoice from `tabPOS Return` where cashier_session=%(session)s and status='Approved'
		) local on i.name=local.invoice
		where i.docstatus=1 and ifnull(i.consolidated_invoice,'')!=''
	""",
		{"session": session},
		as_dict=True,
	)
	if not invoices:
		return
	for row in invoices:
		closing.grand_total += flt(row.grand_total)
		closing.net_total += flt(row.net_total)
		closing.total_quantity += flt(row.total_qty)
	for row in frappe.get_all(
		"Sales Taxes and Charges",
		filters={"parenttype": "POS Invoice", "parent": ["in", [r.name for r in invoices]]},
		fields=["account_head", "rate", "sum(base_tax_amount) as amount"],
		group_by="account_head, rate",
	):
		tax = next(
			(t for t in closing.taxes if t.account_head == row.account_head and t.rate == row.rate), None
		)
		if tax:
			tax.amount += flt(row.amount)
		else:
			closing.append("taxes", row)
