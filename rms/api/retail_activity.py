"""Read models for the standalone retail register. Financial writes use RMS workflows."""

from collections import defaultdict

import frappe
from frappe import _
from frappe.utils import flt

from rms import tender_change
from rms.api import pos
from rms.reservation_payments import DEPOSIT_METHOD


@frappe.whitelist()
def invoices(store):
	"""Enrich only receipts already visible in RMS sales history."""
	history = pos.get_pos_sales_history(store, limit=100)
	from rms.api import retail_invoice
	history.extend(retail_invoice.history(store))
	result = []
	if history:
		names = [row["pos_invoice"] for row in history]
		details = {
			row.name: row
			for row in frappe.get_all(
				"POS Invoice",
				filters={"name": ["in", names], "docstatus": 1},
				fields=[
					"name",
					"customer_name",
					"rms_retail_key",
					"customer",
					"due_date",
					"consolidated_invoice",
					"posting_date",
					"posting_time",
					"currency",
					"grand_total",
					"is_return",
					"rounded_total",
					"rms_retail_session",
					"conversion_rate",
					"outstanding_amount",
				],
			)
		}
		correctable = correctable_sessions({r.rms_retail_session for r in details.values()})
		returned = set(frappe.get_all("POS Return", filters={"source_pos_invoice": ["in", names], "docstatus": ["<", 2],
			"status": ["!=", "Rejected"]}, pluck="source_pos_invoice"))
		receivables = [r.consolidated_invoice for r in details.values() if r.outstanding_amount and r.consolidated_invoice]
		live = dict(frappe.get_all("Sales Invoice", filters={"name": ["in", receivables], "docstatus": 1},
			fields=["name", "outstanding_amount"], as_list=True)) if receivables else {}
		products = defaultdict(list)
		for line in frappe.get_all("POS Invoice Item", filters={"parent": ["in", names], "parenttype": "POS Invoice"},
			fields=["parent", "item_code", "item_name"]):
			products[line.parent].extend([line.item_code, line.item_name])
		methods = defaultdict(list)
		return_payments = defaultdict(list)
		for row in frappe.get_all(
			"Sales Invoice Payment",
			filters={"parenttype": "POS Invoice", "parent": ["in", names], "amount": ["!=", 0]},
			fields=["parent", "mode_of_payment", "amount"],
			order_by="idx asc",
		):
			methods[row.parent].append(row.mode_of_payment)
			if row.amount < 0:
				return_payments[row.parent].append(dict(mode_of_payment=row.mode_of_payment, amount=-row.amount))
		for order in history:
			invoice = details.get(order["pos_invoice"])
			if invoice:
				balance = live.get(invoice.consolidated_invoice, invoice.outstanding_amount) if invoice.outstanding_amount else 0
				total = invoice.rounded_total if invoice.rounded_total is not None else invoice.grand_total
				result.append(
					{
						"name": invoice.name,
						"cart_reference": invoice.rms_retail_key,
						"order": None if invoice.is_return else order["name"],
						"refunds": return_payments[invoice.name],
						"can_change_payment": bool(
							invoice.rms_retail_session in correctable
							and not invoice.is_return
							and not invoice.consolidated_invoice
							and invoice.name not in returned
							and any(method != DEPOSIT_METHOD for method in methods[invoice.name])
						),
						"customer_credit": -flt(total) - sum(p["amount"] for p in return_payments[invoice.name]) if invoice.is_return else 0,
						"party": invoice.customer_name,
						"date": invoice.posting_date,
						"time": str(invoice.posting_time or ""),
						"methods": methods[invoice.name],
						"products": products[invoice.name],
						"status": "returned" if invoice.is_return else ("unpaid" if flt(balance) >= flt(total) else "partial") if flt(balance) > 0 else "paid",
						"customer": invoice.customer,
						"due_date": invoice.due_date,
						"total": total,
						"outstanding": balance,
						"currency": invoice.currency,
						"conversion_rate": invoice.conversion_rate or 1,
					}
				)
		# The sales above are already limited to what the caller may see.
		read_returns = frappe.get_all if pos.can_view_all_invoices() else frappe.get_list
		returns = read_returns(
			"POS Return",
			filters={"store": store, "source_pos_invoice": ["in", names], "status": "Approved"},
			fields=[
				"name",
				"return_pos_invoice",
				"source_pos_invoice",
				"customer",
				"approved_at",
				"refund_total",
				"customer_credit",
				"receivable_reduction",
			],
			order_by="approved_at desc",
			limit_page_length=0,
		)
		refunds = defaultdict(list)
		if returns:
			for payment in frappe.get_all("POS Return Payment",
				filters={"parenttype":"POS Return", "parent":["in", [r.name for r in returns]]},
				fields=["parent", "mode_of_payment", "amount"], order_by="idx asc"):
				refunds[payment.parent].append(payment)
		for ret in returns:
			invoice = details.get(ret.source_pos_invoice)
			if invoice:
				result.append(
					{
						"name": ret.return_pos_invoice or ret.name,
						"return_name": ret.name,
						"source": ret.source_pos_invoice,
						"party": ret.customer,
						"date": str(ret.approved_at or "")[:10],
						"time": str(ret.approved_at or "")[11:19],
						"methods": [p.mode_of_payment for p in refunds[ret.name]],
						"refunds": refunds[ret.name],
						"status": "returned",
						"customer_credit": ret.customer_credit,
						"receivable_reduction": ret.receivable_reduction,
						"total": -flt(ret.refund_total),
						"currency": invoice.currency,
						"conversion_rate": invoice.conversion_rate or 1,
					}
				)
	return sorted(result, key=lambda row: (str(row["date"]), row["time"].zfill(8)), reverse=True)


def correctable_sessions(names):
	"""Open shifts whose tenders the caller may correct: their own, or any for a manager."""
	names = [name for name in names if name]
	if not names or not pos.get_pos_capabilities().get("can_checkout"):
		return set()
	filters = {"name": ["in", names], "status": "Open"}
	if frappe.session.user != "Administrator" and not {"System Manager", "POS Manager"}.intersection(frappe.get_roles()):
		filters["user"] = frappe.session.user
	return set(frappe.get_all("Cashier Session", filters=filters, pluck="name"))


def correctable_invoice(store, invoice_name):
	"""Load and lock a sale whose tenders can still change, with its shift."""
	from rms.api import retail_invoice

	pos.require_pos_role()
	pos.require_pos_action("can_checkout")
	pos.assert_store_access(store)
	invoice = frappe.get_doc("POS Invoice", invoice_name, for_update=True)
	session = retail_invoice.scope(invoice)
	if session.store != store:
		frappe.throw(_("Receipt outside your sales history."), frappe.PermissionError)
	# Holding the shift row keeps it from closing while its tenders change.
	frappe.db.get_value("Cashier Session", session.name, "status", for_update=True)
	if not correctable_sessions([session.name]):
		frappe.throw(_("The mode of payment can only be changed while the shift that sold it is open."))
	if invoice.docstatus != 1 or invoice.is_return or invoice.consolidated_invoice:
		frappe.throw(_("This invoice is already posted to the accounts."))
	if frappe.db.exists("POS Return", {"source_pos_invoice": invoice.name, "docstatus": ["<", 2],
			"status": ["!=", "Rejected"]}):
		frappe.throw(_("This invoice has a return."))
	return invoice, session


def session_methods(session):
	return [row.mode_of_payment for row in session.payments if row.mode_of_payment != DEPOSIT_METHOD]


@frappe.whitelist()
def payment_context(store, invoice_name):
	invoice, session = correctable_invoice(store, invoice_name)
	return {
		"currency": invoice.currency,
		"change": flt(invoice.change_amount),
		"payments": [
			{"name": row.name, "mode_of_payment": row.mode_of_payment, "amount": row.amount}
			for row in invoice.payments
			if row.mode_of_payment != DEPOSIT_METHOD and flt(row.amount)
		],
		"methods": session_methods(session),
	}


@frappe.whitelist(methods=["POST"])
def change_payment(store, invoice_name, payments):
	invoice, session = correctable_invoice(store, invoice_name)
	rows = {row.name: row for row in invoice.payments}
	allowed = set(session_methods(session))
	methods = {}
	for change in frappe.parse_json(payments or "[]"):
		row = rows.get(change.get("name"))
		method = change.get("mode_of_payment")
		if not row or row.mode_of_payment == DEPOSIT_METHOD or method not in allowed:
			frappe.throw(_("Choose a valid session tender."))
		if method != row.mode_of_payment:
			methods[row.name] = method
	if not methods:
		return invoice.name
	before = ", ".join(row.mode_of_payment for row in invoice.payments if row.name in methods)
	tender_change.apply(invoice, methods)
	invoice.flags.rms_tender_change = True
	invoice.flags.ignore_permissions = True
	invoice.save(ignore_permissions=True)
	invoice.add_comment("Info", _("Mode of payment changed from {0} to {1}.").format(
		before, ", ".join(methods.values())))
	return invoice.name


@frappe.whitelist()
def till_activity(store):
	"""Collect cash movements from documents belonging to the caller's open till."""
	pos.require_pos_role()
	pos.assert_store_access(store)
	session = pos.get_user_session(store)
	if not session or session.status != "Open":
		frappe.throw(_("Open your cashier session before viewing its payments."))
	movements = []

	def append(reference, title, date, method, amount):
		movements.append(
			{
				"reference": reference,
				"title": title,
				"date": str(date),
				"method": method,
				"amount": flt(amount),
			}
		)

	from rms.api.retail_credit import shift_receipts
	for receipt in shift_receipts(session.name):
		append(receipt.name, receipt.party, receipt.creation, receipt.mode_of_payment, receipt.amount)
	if pos.get_pos_capabilities().get("can_view_sales_history"):
		from rms.api.retail_invoice import tenders
		for row in tenders(session.name):
			if pos.is_pos_scope_allowed("brand",row.brand) and pos.is_pos_scope_allowed("order_type",row.order_type):
				append(row.invoice,row.customer,row.date,row.mode_of_payment,row.amount)
		order_filters = {"store": store, "cashier_session": session.name, "status": "Paid"}
		for scope, field in (("brand", "restaurant_brand"), ("order_type", "order_type")):
			values = pos.get_pos_user_scope_values(scope)
			if values is not None:
				order_filters[field] = ["in", list(values)]
		orders = {
			row.name: row
			for row in frappe.get_all(
				"POS Order", filters=order_filters, fields=["name", "customer", "modified"]
			)
		}
		if orders:
			for row in frappe.get_all(
				"POS Order Payment",
				filters={
					"parenttype": "POS Order",
					"parent": ["in", list(orders)],
					"mode_of_payment": ["!=", DEPOSIT_METHOD],
				},
				fields=["parent", "mode_of_payment", "amount"],
			):
				order = orders[row.parent]
				append(order.name, order.customer, order.modified, row.mode_of_payment, row.amount)
	for row in frappe.get_list(
		"Shift Expense",
		filters={"store": store, "cashier_session": session.name, "status": "Posted"},
		fields=["name", "expense_category", "creation", "mode_of_payment", "amount"],
		limit_page_length=0,
	):
		append(row.name, row.expense_category, row.creation, row.mode_of_payment, -row.amount)
	returns = {}
	for row in frappe.get_list(
		"POS Return",
		filters={"store": store, "cashier_session": session.name, "status": "Approved"},
		fields=["name", "source_pos_invoice", "customer", "approved_at"],
		limit_page_length=0,
	):
		order = pos.get_pos_order_for_invoice(row.source_pos_invoice, ["restaurant_brand", "order_type"])
		if (
			order
			and pos.is_pos_scope_allowed("brand", order.restaurant_brand)
			and pos.is_pos_scope_allowed("order_type", order.order_type)
		):
			returns[row.name] = row
	if returns:
		from rms.api.retail_invoice import shift_refund_payments
		for row in shift_refund_payments(list(returns)):
			ret = returns[row.parent]
			append(ret.name, ret.customer, ret.approved_at, row.mode_of_payment, -row.amount)
	if pos.get_pos_capabilities().get("can_view_tables"):
		for row in frappe.get_list(
			"Reservation Payment",
			filters={"store": store, "cashier_session": session.name, "kind": ["in", ["Receive", "Refund"]]},
			fields=["reservation", "creation", "mode_of_payment", "amount", "kind"],
			limit_page_length=0,
		):
			append(
				row.reservation,
				row.reservation,
				row.creation,
				row.mode_of_payment,
				row.amount if row.kind == "Receive" else -row.amount,
			)
	from rms.api.retail_till import deposit_options
	return {
		"deposit_options": deposit_options(session),
		"movements": sorted(movements, key=lambda row: row["date"], reverse=True),
		"methods": [row.mode_of_payment for row in session.payments],
		"can_make_payment_entry": bool(frappe.has_permission("Payment Entry", "create")),
	}


@frappe.whitelist()
def return_context(store, invoice_name):
	"""Fetch one selected receipt using the same eligibility checks as request_pos_return."""
	pos.require_pos_role()
	pos.assert_store_access(store)
	session = pos.get_user_session(store)
	if not session or session.status != "Open":
		frappe.throw(_("Open your Cashier Session before requesting a return."))
	lines = pos.get_returnable_sale_items(invoice_name, session=session, explain_deadline=True)
	profile = frappe.get_doc("POS Profile", session.pos_profile)
	source = frappe.db.get_value("POS Invoice", invoice_name, ["customer", "total", "grand_total"], as_dict=True) if lines else None
	return {
		"customer": source and source.customer,
		"refund_ratio": flt(source.grand_total) / flt(source.total) if source and flt(source.total) else 1,
		"can_credit": bool(lines and profile.allow_partial_payment and source.customer != profile.customer),
		"lines": lines,
		"refund_methods": frappe.get_all(
			"POS Payment Method",
			filters={"parent": session.pos_profile, "parenttype": "POS Profile", "allow_in_returns": 1},
			fields=["mode_of_payment"],
			order_by="idx asc",
		),
		"action_reasons": frappe.get_all(
			"POS Action Reason",
			filters={"enabled": 1, "applies_to": ["in", ["Both", "Return"]]},
			fields=["name", "reason"],
			order_by="reason asc",
		),
	}
