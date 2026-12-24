"""Cash in every drawer right now, including shifts that have not reached the ledger."""

import frappe
from frappe import _
from frappe.utils import add_to_date, flt, get_datetime, now_datetime, nowdate

from rms import treasury

# A connected branch is contacted about once a minute.
STALE_AFTER_MINUTES = 5


@frappe.whitelist()
def get_balances():
	frappe.has_permission("Treasury", "read", throw=True)
	role = frappe.conf.get("arab_streaming_site_role")
	stores = _stores(role)
	names = [store.name for store in stores]
	treasuries = (
		frappe.get_all(
			"Treasury",
			filters={"store": ["in", names], "enabled": 1},
			fields=["name", "title", "store", "treasury_type", "cash_account"],
			order_by="title",
		)
		if names
		else []
	)
	shifts = (
		frappe.get_all(
			"Cashier Session",
			filters={"store": ["in", names], "status": ["in", ["Open", "Closing"]], "closed_at": ["is", "not set"]},
			pluck="name",
			order_by="opened_at",
		)
		if names
		else []
	)
	open_shifts = [_open_shift(name) for name in shifts]
	by_drawer = {shift["treasury"]: shift for shift in open_shifts if shift["treasury"]}
	# A Slave does not hold purchases paid from the safe, so its ledger is incomplete there.
	show_safes = role != "Slave" and frappe.has_permission("GL Entry", "read")
	result = []
	for store in stores:
		own = [row for row in treasuries if row.store == store.name]
		drawers = [
			_drawer(row, by_drawer.get(row.name)) for row in own if row.treasury_type == treasury.DRAWER
		]
		listed = {drawer["name"] for drawer in drawers}
		# Shifts opened before the Store had drawers still hold cash.
		drawers += [
			dict(shift, name=None, title=None)
			for shift in open_shifts
			if shift["store"] == store.name and shift["treasury"] not in listed
		]
		if not own and not drawers:
			continue
		result.append(
			{
				"name": store.name,
				"title": store.title or store.name,
				"currency": frappe.get_cached_value("Company", store.company, "default_currency"),
				"cash": flt(sum(drawer["cash"] for drawer in drawers), 2),
				"drawers": drawers,
				"safes": [
					{"name": row.name, "title": row.title, "cash": _ledger_balance(row.cash_account)}
					for row in own
					if row.treasury_type == treasury.SAFE
				]
				if show_safes
				else [],
				"connection": _connection(store.streaming_branch) if role == "Master" else None,
			}
		)
	return {"stores": result, "updated_at": str(now_datetime()), "is_master": role == "Master"}


def _stores(role):
	rows = frappe.get_all(
		"Store",
		filters={"enabled": 1},
		fields=["name", "title", "company", "streaming_branch"],
		order_by="title",
	)
	if role == "Slave":
		from arab_streaming.streaming.ownership import can_operate_branch

		rows = [row for row in rows if can_operate_branch(row.streaming_branch)]
	user = frappe.session.user
	if "System Manager" in frappe.get_roles(user):
		return rows
	pos_user = frappe.db.get_value("POS User", {"user": user}, ["name", "enabled"], as_dict=True)
	if pos_user:
		if not pos_user.enabled:
			frappe.throw(_("Your POS User account is disabled."), frappe.PermissionError)
		assigned = set(
			frappe.get_all(
				"POS User Store", filters={"parent": pos_user.name, "parenttype": "POS User"}, pluck="store"
			)
		)
		return [row for row in rows if row.name in assigned]
	assignments = frappe.get_all(
		"Store User Assignment", filters={"enabled": 1, "parenttype": "Store"}, fields=["parent", "user"]
	)
	allowed = {row.parent for row in assignments if row.user == user}
	restricted = {row.parent for row in assignments} - allowed
	return [row for row in rows if row.name not in restricted]


def _open_shift(name):
	"""Use the same expected amounts the cashier is reconciled against at close."""
	session = frappe.get_doc("Cashier Session", name)
	session.update_expected_amounts()
	opening, cash = (treasury.cash_total(session, field) for field in ("opening_amount", "expected_amount"))
	return {
		"treasury": session.treasury,
		"store": session.store,
		"status": session.status,
		"cash": cash,
		"opening": opening,
		"movement": flt(cash - opening, 2),
		"other": [
			{"method": row.mode_of_payment, "amount": flt(row.expected_amount, 2)}
			for row in session.payments
			if not treasury.is_cash(row.mode_of_payment) and flt(row.expected_amount, 2)
		],
		"session": session.name,
		"cashier": frappe.db.get_value("User", session.user, "full_name") or session.user,
		"since": str(session.opened_at),
	}


def _drawer(row, shift):
	if shift:
		return dict(shift, name=row.name, title=row.title)
	last = treasury.previous_shift(row.name)
	return {
		"name": row.name,
		"title": row.title,
		"status": "Closed" if last else "Unused",
		"cash": flt(last.cash_left, 2) if last else 0.0,
		"other": [],
		"session": last.name if last else None,
		"cashier": (frappe.db.get_value("User", last.user, "full_name") or last.user) if last else None,
		"since": str(frappe.db.get_value("Cashier Session", last.name, "closed_at")) if last else None,
	}


def _ledger_balance(account):
	return flt(
		frappe.db.sql(
			"""select sum(debit - credit) from `tabGL Entry`
			where account = %s and is_cancelled = 0 and posting_date <= %s""",
			(account, nowdate()),
		)[0][0],
		2,
	)


def _connection(branch):
	"""When this Master last exchanged data with the branch; older figures may be out of date."""
	peers = frappe.get_all(
		"Slave Instance", filters={"restaurant_branch": branch, "enabled": 1}, fields=["name", "connection_status"]
	) if branch else []
	peer = next((row for row in peers if row.connection_status == "Connected"), None)
	at = peer and frappe.db.get_value(
		"Streaming Peer State", {"instance_type": "Slave Instance", "instance_name": peer.name}, "last_delivery"
	)
	current = bool(at) and get_datetime(at) >= add_to_date(now_datetime(), minutes=-STALE_AFTER_MINUTES)
	return {"current": current, "at": str(at) if at else None}
