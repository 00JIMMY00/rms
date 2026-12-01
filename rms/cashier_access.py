"""Retail terminal access is anchored to the authenticated user's POS User."""

import re
from urllib.parse import unquote

import frappe
from frappe import _
from frappe.utils.password import check_password, update_password


def profile(allow_locked=False):
	user = frappe.session.user
	row = frappe.db.get_value(
		"POS User", {"user": user, "enabled": 1}, ["name", "terminal_locked"], as_dict=True
	)
	if user == "Guest" or not row:
		frappe.throw(_("An enabled POS User is required."), frappe.PermissionError)
	if row.terminal_locked and not allow_locked:
		frappe.throw(_("Register locked. Open Retail POS to unlock."), frappe.PermissionError)
	return row


def guard_request():
	expected = frappe.get_request_header("X-RMS-Operator")
	if expected and unquote(expected) != frappe.session.user:
		frappe.throw(_("The signed-in cashier changed. Reload the register."), frappe.PermissionError)
	path = frappe.request.path
	method = frappe.form_dict.get("cmd") or ""
	for prefix in ("/api/method/", "/api/v1/method/", "/api/v2/method/"):
		if path.startswith(prefix):
			method = path[len(prefix) :]
			break
	if (
		method.startswith(("rms.api.", "rms.expenses.", "rms.reservation_payments."))
		and method != "rms.api.pos.get_pos_user_role_summary"
	):
		profile()


@frappe.whitelist(methods=["POST"])
def set_pin(name, pwd):
	if frappe.db.get_value("POS User", {"user": frappe.session.user}, "terminal_locked"):
		frappe.throw(_("Unlock your register before changing a PIN."), frappe.PermissionError)
	doc = frappe.get_doc("POS User", name)
	doc.check_permission("write")
	if (doc.user == "Administrator" and frappe.session.user != "Administrator") or (
		"System Manager" in frappe.get_roles(doc.user) and "System Manager" not in frappe.get_roles()
	):
		frappe.throw(_("You cannot configure this manager’s PIN."), frappe.PermissionError)
	if not isinstance(pwd, str) or not re.fullmatch(r"[0-9]{6,12}", pwd):
		frappe.throw(_("Enter a PIN of 6 to 12 digits."))
	update_password(name, pwd, "POS User", "cashier_pin")
	doc.db_set("pin_configured", 1)
	doc.add_comment("Info", _("Cashier PIN configured."))


@frappe.whitelist(methods=["POST"])
def lock():
	row = profile(allow_locked=True)
	if not frappe.db.get_value("POS User", row.name, "pin_configured"):
		frappe.throw(_("Set a cashier PIN on your POS User before locking."))
	if not row.terminal_locked:
		frappe.db.set_value("POS User", row.name, "terminal_locked", 1)
		frappe.get_doc("POS User", row.name).add_comment("Info", _("Register locked."))


@frappe.whitelist(methods=["POST"])
def unlock(pwd):
	row = profile(allow_locked=True)
	if not row.terminal_locked:
		return
	key = frappe.cache.make_key("rms:pin-attempts:" + row.name)
	count = frappe.cache.incr(key)
	if count == 1:
		frappe.cache.expire(key, 300)
	if count > 5:
		frappe.throw(_("Too many attempts. Try again in five minutes."), frappe.PermissionError)
	try:
		check_password(row.name, str(pwd), "POS User", "cashier_pin", delete_tracker_cache=False)
	except frappe.AuthenticationError:
		frappe.throw(_("Incorrect cashier PIN."))
	frappe.db.set_value("POS User", row.name, "terminal_locked", 0)
	frappe.cache.delete(key)
	frappe.get_doc("POS User", row.name).add_comment("Info", _("Register unlocked."))
