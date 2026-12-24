"""Where register money goes: drawer accounts, carried balances and shift handover."""

import frappe
from frappe import _
from frappe.utils import flt, nowdate

DRAWER = "Cashier Drawer"
SAFE = "Main Safe"


def is_cash(mode_of_payment):
	return frappe.get_cached_value("Mode of Payment", mode_of_payment, "type") == "Cash"


def session_treasury(session):
	"""Return the drawer of a shift. Shifts opened before drawers existed have none."""
	name = getattr(session, "treasury", None)
	return frappe.get_cached_doc("Treasury", name) if name else None


def treasury_account(treasury, mode_of_payment):
	"""The account set on the treasury, or None to use the Mode of Payment account."""
	if not treasury:
		return None
	if isinstance(treasury, str):
		treasury = frappe.get_cached_doc("Treasury", treasury)
	if is_cash(mode_of_payment):
		return treasury.cash_account
	return next((row.account for row in treasury.accounts if row.mode_of_payment == mode_of_payment), None)


def invoice_account(mode_of_payment, company, treasury=None):
	from erpnext.accounts.doctype.sales_invoice.sales_invoice import get_bank_cash_account

	return treasury_account(treasury, mode_of_payment) or get_bank_cash_account(mode_of_payment, company)["account"]


def cash_total(session, field):
	return flt(sum(flt(row.get(field)) for row in session.payments if is_cash(row.mode_of_payment)), 2)


def previous_shift(treasury):
	"""The last closed shift on this drawer, whose remaining cash opens the next one."""
	rows = frappe.get_all(
		"Cashier Session",
		filters={"treasury": treasury, "status": ["in", ["Closing", "Closed"]], "closed_at": ["is", "set"]},
		fields=["name", "cash_left", "user"],
		order_by="closed_at desc, creation desc",
		limit=1,
	)
	return rows[0] if rows else None


def lock_drawer(treasury, exclude=None):
	"""Allow one shift per drawer, including two cashiers opening at the same moment."""
	frappe.db.get_value("Treasury", treasury, "name", for_update=True)
	filters = {"treasury": treasury, "status": ["in", ["Open", "Closing"]], "closed_at": ["is", "not set"]}
	if exclude:
		filters["name"] = ["!=", exclude]
	other = frappe.db.get_value("Cashier Session", filters, ["name", "user"], as_dict=True)
	if other:
		cashier = frappe.db.get_value("User", other.user, "full_name") or other.user
		frappe.throw(
			_("This drawer already has an open shift for {0}. Close shift {1} first.").format(cashier, other.name)
		)


def _journal(session, rows, remark):
	"""Submit one balanced entry. Journal Entries already stream from a Slave to the Master."""
	rows = [(account, flt(amount, 2)) for account, amount in rows if flt(amount, 2)]
	if not rows:
		return None
	company = frappe.db.get_value("Store", session.store, "company")
	cost_center = frappe.get_cached_value("Company", company, "cost_center")
	accounts = []
	for account, amount in rows:
		row = {
			"account": account,
			"debit_in_account_currency": max(amount, 0),
			"credit_in_account_currency": max(-amount, 0),
		}
		if frappe.get_cached_value("Account", account, "report_type") == "Profit and Loss":
			if not cost_center:
				frappe.throw(_("Set a default Cost Center on Company {0}.").format(company))
			row["cost_center"] = cost_center
		accounts.append(row)
	actor = frappe.session.user
	try:
		# The cashier is authorized by the shift. Ledger documents are posted as in shift expenses.
		frappe.set_user("Administrator")
		journal = frappe.get_doc(
			{
				"doctype": "Journal Entry",
				"voucher_type": "Journal Entry",
				"company": company,
				"posting_date": nowdate(),
				"user_remark": remark,
				"accounts": accounts,
			}
		).insert(ignore_permissions=True)
		journal.submit()
	finally:
		frappe.set_user(actor)
	return journal.name


def post_opening(session):
	"""Record the first float of a drawer, or a count that differs from what the last shift left."""
	treasury = session_treasury(session)
	if not treasury:
		return None
	counted = cash_total(session, "opening_amount")
	previous = previous_shift(treasury.name)
	if previous:
		change, source = flt(counted - flt(previous.cash_left), 2), treasury.difference_account
		remark = _("Drawer count difference when opening shift {0} · {1} · {2}")
	else:
		change, source = counted, frappe.db.get_value("Treasury", treasury.main_safe, "cash_account")
		remark = _("Opening float for shift {0} · {1} · {2}")
	return _journal(
		session,
		[(treasury.cash_account, change), (source, -change)],
		remark.format(session.name, treasury.title, session.user),
	)


def normalize_deposit(session, counted, value):
	"""Validate the cash handed to the main safe against the counted cash."""
	from rms.api import retail_credit

	if value in (None, ""):
		return 0.0
	amount = flt(retail_credit.money(value), 2)
	if not getattr(session, "treasury", None):
		if amount:
			frappe.throw(_("This shift has no drawer to hand over cash from."))
		return 0.0
	if amount < 0 or amount > flt(counted, 2):
		frappe.throw(_("The amount handed to the main safe cannot exceed the counted cash."))
	return amount


def post_closing(session):
	"""Post the handover and the count difference together, leaving the counted cash in the drawer account."""
	treasury = session_treasury(session)
	if not treasury:
		return None
	deposit = flt(session.deposit_amount, 2)
	difference = flt(cash_total(session, "actual_amount") - cash_total(session, "expected_amount"), 2)
	safe = frappe.db.get_value("Treasury", treasury.main_safe, "cash_account") if deposit else None
	return _journal(
		session,
		[
			(treasury.cash_account, difference - deposit),
			(safe, deposit),
			(treasury.difference_account, -difference),
		],
		_("Shift close {0} · {1} · {2}: handed over {3}, difference {4}").format(
			session.name, treasury.title, session.user, deposit, difference
		),
	)


def drawer_summary(session=None, treasury=None):
	"""What the open and close shift screens show about this drawer."""
	doc = session_treasury(session) if session else (frappe.get_cached_doc("Treasury", treasury) if treasury else None)
	if not doc:
		return None
	previous = None if session else previous_shift(doc.name)
	return {
		"name": doc.name,
		"title": doc.title,
		"main_safe": frappe.db.get_value("Treasury", doc.main_safe, "title"),
		"carried": flt(previous.cash_left) if previous else None,
	}


def ensure_difference_account(company):
	"""One short and over account per company, created on first use."""
	frappe.db.sql("select name from tabCompany where name=%s for update", company)
	name = frappe.db.get_value("Account", {"company": company, "account_name": "Cashier Short and Over"}, "name")
	if name:
		return name
	parent = frappe.db.get_value(
		"Account", {"company": company, "account_name": "Indirect Expenses", "is_group": 1}, "name"
	) or frappe.db.get_value(
		"Account",
		{"company": company, "root_type": "Expense", "is_group": 1, "parent_account": ["is", "not set"]},
		"name",
	)
	if not parent:
		frappe.throw(_("Set up expense accounts for Company {0} first.").format(company))
	return _create_account(company, "Cashier Short and Over", parent)


def create_cash_account(company, title):
	"""Create the ledger beside the company's current cash account."""
	default = frappe.get_cached_value("Company", company, "default_cash_account")
	parent = (default and frappe.db.get_value("Account", default, "parent_account")) or frappe.db.get_value(
		"Account", {"company": company, "account_type": "Cash", "is_group": 1}, "name"
	)
	if not parent:
		frappe.throw(_("Choose a Cash Account, or set a default Cash Account on Company {0}.").format(company))
	if frappe.db.exists("Account", {"company": company, "account_name": title}):
		frappe.throw(_("An account named {0} already exists. Choose it, or rename the treasury.").format(title))
	return _create_account(company, title, parent, account_type="Cash")


def _create_account(company, title, parent, **values):
	return (
		frappe.get_doc(
			{
				"doctype": "Account",
				"company": company,
				"account_name": title,
				"parent_account": parent,
				"account_currency": frappe.get_cached_value("Company", company, "default_currency"),
				"is_group": 0,
				**values,
			}
		)
		.insert(ignore_permissions=True)
		.name
	)
