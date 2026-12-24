import hashlib
import re
from decimal import Decimal, InvalidOperation

import frappe
from rms.registers import assert_device, current_printer, opening_device
from frappe import _
from frappe.utils import cint, flt, now_datetime, nowdate

from rms.stock import create_material_issue
from rms.snapshots import parse_json_rows
from rms.rms.doctype.selling_product_modifier_group.selling_product_modifier_group import (
	allows_multiple_selections,
	get_maximum_selections,
	get_minimum_selections,
)
from rms.taxes import (
	allow_rms_cashier_session_pos_invoice,
	prevent_pos_item_price_autoinsert,
)
POS_ROLES = {"POS Cashier", "POS Manager", "System Manager"}
POS_CAPABILITIES = (
	"can_use_retail_documents", "can_payout", "can_view_open_orders", "can_view_sales_history", "can_reprint_receipts",
	"can_checkout", "can_apply_manual_discount", "can_cancel_orders",
	"is_authorizer", "can_request_returns",
	"can_return_waste", "can_return_without_invoice", "can_supervise_discounts", "can_create_retail_items", "can_maintain_retail_prices",
	"can_view_expected_amounts", "can_view_all_invoices",
)
POS_USER_SCOPES = {
	"brand": ("POS User Brand", "restaurant_brand", "allowed_brands"),
	"order_type": ("POS User Order Type", "order_type", "allowed_order_types"),
}


def get_pos_return_permission_query(user=None):
	user = user or frappe.session.user
	roles = set(frappe.get_roles(user))
	if user == "Administrator" or "System Manager" in roles:
		return ""
	if "POS Manager" in roles:
		pos_user = frappe.db.get_value("POS User", {"user": user, "enabled": 1}, "name")
		if pos_user:
			user_sql = frappe.db.escape(user)
			return f"`tabPOS Return`.store in (select pus.store from `tabPOS User Store` pus inner join `tabPOS User` pu on pu.name = pus.parent where pus.parenttype = 'POS User' and pu.user = {user_sql} and pu.enabled = 1)"
		user_sql = frappe.db.escape(user)
		return f"(`tabPOS Return`.store in (select sua.parent from `tabStore User Assignment` sua where sua.user = {user_sql} and sua.enabled = 1) or not exists (select 1 from `tabStore User Assignment` sua2 where sua2.parent = `tabPOS Return`.store and sua2.enabled = 1))"
	if "POS Cashier" in roles:
		return f"`tabPOS Return`.owner = {frappe.db.escape(user)}"
	return "1 = 0"


def has_pos_return_permission(doc, user=None, permission_type=None, ptype=None):
	permission_type = ptype or permission_type
	user = user or frappe.session.user
	from rms.streaming_replica import upstream

	if user == frappe.session.user and upstream(doc):
		return True  # Normal DocPerms still apply; only the interactive role veto is lifted.
	roles = set(frappe.get_roles(user))
	if user == "Administrator" or "System Manager" in roles:
		return True
	if permission_type == "read" and doc.owner == user:
		return True
	if "POS Manager" in roles and permission_type in ("read", "write"):
		return _user_has_store_access(user, doc.store)
	return False


def get_shift_expense_permission_query(user=None):
	user = user or frappe.session.user
	roles = set(frappe.get_roles(user))
	if user == "Administrator" or "System Manager" in roles:
		return ""
	if "POS Manager" in roles:
		pos_user = frappe.db.get_value("POS User", {"user": user, "enabled": 1}, "name")
		if pos_user:
			user_sql = frappe.db.escape(user)
			return f"`tabShift Expense`.store in (select pus.store from `tabPOS User Store` pus inner join `tabPOS User` pu on pu.name = pus.parent where pus.parenttype = 'POS User' and pu.user = {user_sql} and pu.enabled = 1)"
		if frappe.db.exists("POS User", {"user": user}):
			return "1 = 0"
		user_sql = frappe.db.escape(user)
		return f"(`tabShift Expense`.store in (select sua.parent from `tabStore User Assignment` sua where sua.user = {user_sql} and sua.enabled = 1) or not exists (select 1 from `tabStore User Assignment` sua2 where sua2.parent = `tabShift Expense`.store and sua2.enabled = 1))"
	if "POS Cashier" in roles:
		return f"`tabShift Expense`.owner = {frappe.db.escape(user)}"
	return "1 = 0"


def get_approval_challenge_permission_query(user=None):
	user = user or frappe.session.user
	roles = set(frappe.get_roles(user))
	if user == "Administrator" or "System Manager" in roles:
		return ""
	if "POS Manager" not in roles:
		return "1 = 0"
	pos_user = frappe.db.get_value("POS User", {"user": user, "enabled": 1}, "name")
	if pos_user:
		user_sql = frappe.db.escape(user)
		return f"`tabApproval Challenge`.store in (select pus.store from `tabPOS User Store` pus inner join `tabPOS User` pu on pu.name = pus.parent where pus.parenttype = 'POS User' and pu.user = {user_sql} and pu.enabled = 1)"
	if frappe.db.exists("POS User", {"user": user}):
		return "1 = 0"
	user_sql = frappe.db.escape(user)
	return f"(`tabApproval Challenge`.store in (select sua.parent from `tabStore User Assignment` sua where sua.user = {user_sql} and sua.enabled = 1) or not exists (select 1 from `tabStore User Assignment` sua2 where sua2.parent = `tabApproval Challenge`.store and sua2.enabled = 1))"


def has_shift_expense_permission(doc, user=None, permission_type=None, ptype=None):
	permission_type = ptype or permission_type
	user = user or frappe.session.user
	from rms.streaming_replica import upstream

	if user == frappe.session.user and upstream(doc):
		return True  # Normal DocPerms still apply; only the interactive role veto is lifted.
	roles = set(frappe.get_roles(user))
	if user == "Administrator" or "System Manager" in roles:
		return True
	if "POS Manager" in roles and permission_type in ("read", "write"):
		return _user_has_store_access(user, doc.store)
	return bool(permission_type == "read" and "POS Cashier" in roles and doc.owner == user)


def has_approval_challenge_permission(doc, user=None, permission_type=None, ptype=None):
	permission_type = ptype or permission_type
	user = user or frappe.session.user
	roles = set(frappe.get_roles(user))
	if user == "Administrator" or "System Manager" in roles:
		return True
	return bool("POS Manager" in roles and permission_type == "read" and _user_has_store_access(user, doc.store))


def _user_has_store_access(user, store):
	pos_user = frappe.db.get_value("POS User", {"user": user, "enabled": 1}, "name")
	if pos_user:
		return bool(frappe.db.exists("POS User Store", {
			"parent": pos_user, "parenttype": "POS User", "store": store,
		}))
	return False


def require_pos_role():
	from rms.cashier_access import profile
	profile()
	if frappe.session.user == "Guest" or not (set(frappe.get_roles(frappe.session.user)) & POS_ROLES):
		frappe.throw(_("You do not have a POS role."), frappe.PermissionError)


def get_pos_capabilities(user=None):
	user = user or frappe.session.user
	roles = set(frappe.get_roles(user))
	can_approve_discount = bool(roles & {"POS Manager", "System Manager"})
	pos_user = get_active_pos_user(user)
	if not pos_user:
		return dict.fromkeys((*POS_CAPABILITIES, "can_approve_discount"), False)
	values = frappe.db.get_value("POS User", pos_user, list(POS_CAPABILITIES), as_dict=True) or {}
	operation_permissions = {"is_authorizer", "can_use_retail_documents", "can_payout", "can_create_retail_items", "can_maintain_retail_prices", "can_request_returns", "can_return_waste", "can_view_expected_amounts", "can_view_all_invoices"}
	return {**{fieldname: bool(values.get(fieldname, 0) if fieldname in operation_permissions else
		1 if values.get(fieldname) is None else values.get(fieldname)) for fieldname in POS_CAPABILITIES},
		"can_approve_discount": can_approve_discount and bool(values.get("can_supervise_discounts"))}


@frappe.whitelist()
def get_pos_user_role_summary(user):
	"""Return the effective roles shown on POS User forms to authorized managers."""
	if not frappe.has_permission("POS User", "read"):
		frappe.throw(_("You are not permitted to read POS User records."), frappe.PermissionError)
	if not frappe.db.get_value("User", {"name": user, "enabled": 1}, "name"):
		frappe.throw(_("Select an enabled Frappe User."))
	return ", ".join(sorted(set(frappe.get_roles(user))))


def require_pos_capability(fieldname):
	if fieldname not in POS_CAPABILITIES:
		frappe.throw(_("Unknown POS permission."), frappe.PermissionError)
	if not get_pos_capabilities().get(fieldname, False):
		frappe.throw(_("Your POS User permissions do not allow this action."), frappe.PermissionError)


def require_pos_action(fieldname):
	require_pos_role()
	require_pos_capability(fieldname)


def get_pos_user_scope_values(scope, user=None):
	"""Return a selected per-user allowlist, or None when that scope is unrestricted."""
	if scope not in POS_USER_SCOPES:
		frappe.throw(_("Unknown POS data scope."), frappe.PermissionError)
	user = user or frappe.session.user
	pos_user = get_active_pos_user(user)
	if not pos_user:
		return None
	doctype, link_field, table_field = POS_USER_SCOPES[scope]
	values = set(frappe.get_all(doctype, filters={
		"parent": pos_user, "parenttype": "POS User", "parentfield": table_field,
	}, pluck=link_field))
	return values or None


def is_pos_scope_allowed(scope, value, user=None):
	allowed = get_pos_user_scope_values(scope, user)
	return allowed is None or value in allowed


def require_pos_scope(scope, value):
	if value and not is_pos_scope_allowed(scope, value):
		frappe.throw(_("Your POS User permissions do not allow this {0}.").format(scope.replace("_", " ")), frappe.PermissionError)


def require_order_scope(order):
	require_pos_scope("brand", order.restaurant_brand)
	require_pos_scope("order_type", order.order_type)


def get_active_pos_user(user):
	pos_user = frappe.db.get_value("POS User", {"user": user, "enabled": 1}, "name")
	if not pos_user and frappe.db.exists("POS User", {"user": user}):
		frappe.throw(_("Your POS User account is disabled."), frappe.PermissionError)
	return pos_user


def get_pos_profile_for_store(store, user=None):
	"""Resolve the cashier's assigned till profile, falling back to the Store default."""
	user = user or frappe.session.user
	pos_user = get_active_pos_user(user)
	if pos_user:
		profile = frappe.db.get_value("POS User Store", {
			"parent": pos_user, "parenttype": "POS User", "store": store,
		}, "pos_profile")
		if profile:
			return profile
	return frappe.db.get_value("Store", store, "pos_profile")


def _is_counted(opening_name):
	"""A counted shift keeps its opening entry until consolidation finishes."""
	return bool(frappe.db.exists("Cashier Session", {"pos_opening_entry": opening_name, "closed_at": ["is", "set"]}))


def get_profile_for_new_session(store, user):
	"""Return an unused cashier profile, cloning the Store profile for POS Users when needed."""
	profile_name = get_pos_profile_for_store(store.name, user)
	if not profile_name:
		return None
	filters = {"pos_profile": profile_name, "status": "Open", "docstatus": 1}
	opening = frappe.db.get_value("POS Opening Entry", filters, ["name", "user"], as_dict=True)
	if opening and opening.user != user and _is_counted(opening.name):
		opening = next((row for row in frappe.get_all("POS Opening Entry", filters=filters,
			fields=["name", "user"]) if not _is_counted(row.name)), None)
	if not opening or opening.user == user:
		return profile_name

	pos_user = get_active_pos_user(user)
	if not pos_user:
		cashier = frappe.db.get_value("User", opening.user, "full_name") or opening.user
		frappe.throw(_("{0} is already open for {1}. Assign this cashier a separate POS Profile in POS User → Assigned Stores to open another session.").format(profile_name, cashier))

	base_profile = frappe.get_doc("POS Profile", profile_name)
	full_name = frappe.db.get_value("User", user, "full_name") or user.split("@", 1)[0]
	profile_slug = re.sub(r"[^a-z0-9]+", "-", f"{store.name}-{full_name}".lower()).strip("-")[:110]
	profile_suffix = hashlib.sha256(f"{store.name}|{user}".encode()).hexdigest()[:8]
	profile_copy_name = f"RMS-{profile_slug}-{profile_suffix}"
	if frappe.db.exists("POS Profile", profile_copy_name):
		profile_copy = frappe.get_doc("POS Profile", profile_copy_name)
		if profile_copy.company != store.company or profile_copy.disabled:
			frappe.throw(_("An automatically assigned cashier POS Profile is disabled or belongs to another Company."))
	else:
		profile_copy = frappe.copy_doc(base_profile)
		profile_copy.name = profile_copy_name
		profile_copy.disabled = 0
		profile_copy.set("applicable_for_users", [])
		profile_copy.append("applicable_for_users", {"user": user, "default": 1})
		profile_copy.insert(ignore_permissions=True)

	user_doc = frappe.get_doc("POS User", pos_user)
	store_assignment = next((row for row in user_doc.stores if row.store == store.name), None)
	if not store_assignment:
		frappe.throw(_("This POS User is not assigned to the selected Store."), frappe.PermissionError)
	store_assignment.pos_profile = profile_copy.name
	user_doc.save(ignore_permissions=True)
	return profile_copy.name


def create_cashier_session_for_opening(store, profile_name, opening, opening_amounts=None):
	"""Attach an existing ERPNext opening entry to its RMS cashier session."""
	doc = frappe.get_doc({"doctype": "Cashier Session", "user": frappe.session.user,
		"store": store, "pos_profile": profile_name, "pos_opening_entry": opening.name, "payments": []})
	doc.load_store_defaults()
	doc.load_payment_methods()
	amounts = opening_amounts or {
		row.mode_of_payment: row.opening_amount for row in (opening.get("balance_details") or [])
	}
	for row in doc.payments:
		row.opening_amount = flt(amounts.get(row.mode_of_payment, 0))
	doc.insert(ignore_permissions=True)
	if doc.treasury:
		from rms.treasury import post_opening

		doc.opening_journal = post_opening(doc)
		if doc.opening_journal:
			doc.save(ignore_permissions=True)
	return doc


def assert_store_access(store_name):
	store = frappe.db.get_value("Store", store_name, ["name", "enabled", "pos_profile", "company", "streaming_branch"], as_dict=True)
	if not store or not store.enabled:
		frappe.throw(_("Choose an enabled Store."))
	from arab_streaming.streaming.ownership import assert_local_branch_writer

	assert_local_branch_writer(store.get("streaming_branch"))
	pos_user = get_active_pos_user(frappe.session.user)
	if pos_user:
		if not frappe.db.exists("POS User Store", {
			"parent": pos_user, "parenttype": "POS User", "store": store_name,
		}):
			frappe.throw(_("You are not assigned to this Store as a POS User."), frappe.PermissionError)
		return store
	frappe.throw(_("An enabled POS User is required."), frappe.PermissionError)


def get_user_session(store_name=None, *, local_only=True, user=None, exclude=None):
	"""Return this site's till; replicated branch sessions remain reporting data.

	A counted shift (`closed_at` set) only awaits consolidation and is no longer a till.
	"""
	filters = {"user": user or frappe.session.user, "status": ["in", ["Open", "Closing"]], "closed_at": ["is", "not set"]}
	if store_name:
		filters["store"] = store_name
	if exclude:
		filters["name"] = ["!=", exclude]
	if local_only:
		from rms.streaming_policy import is_store_operated_locally

		for row in frappe.get_all("Cashier Session", filters=filters, fields=["name", "store"], order_by="creation desc"):
			if is_store_operated_locally(row.store):
				return frappe.get_doc("Cashier Session", row.name)
		return None
	name = frappe.db.get_value("Cashier Session", filters, "name")
	return frappe.get_doc("Cashier Session", name) if name else None


@frappe.whitelist()
def get_expense_context():
	from rms.expenses import get_expense_context as _get_expense_context

	return _get_expense_context()


@frappe.whitelist()
def get_manager_pending_shift_expenses():
	from rms.expenses import get_manager_pending_shift_expenses as _get_manager_pending_shift_expenses

	return _get_manager_pending_shift_expenses()


@frappe.whitelist()
def create_shift_expense(expense_category, amount, mode_of_payment, remarks=None, attachment=None):
	from rms.expenses import create_shift_expense as _create_shift_expense

	return _create_shift_expense(expense_category, amount, mode_of_payment, remarks, attachment)


@frappe.whitelist()
def redeem_shift_expense_approval_code(expense_name, code):
	from rms.expenses import redeem_shift_expense_approval_code as _redeem

	return _redeem(expense_name, code)


@frappe.whitelist(methods=['POST'])
def request_shift_expense_approval_code(expense_name, approver, resend=0):
	from rms.expenses import request_shift_expense_approval_code as _request
	return _request(expense_name, approver, resend)


@frappe.whitelist()
def issue_shift_expense_approval_code(expense_name):
	from rms.expenses import issue_shift_expense_approval_code as _issue

	return _issue(expense_name)


@frappe.whitelist()
def reject_shift_expense(expense_name, reason):
	from rms.expenses import reject_shift_expense as _reject

	return _reject(expense_name, reason)


def get_brands(store_name):
	allowed = get_pos_user_scope_values("brand")
	rows = frappe.get_all(
		"Store Brand Assignment",
		filters={"parent": store_name, "parenttype": "Store"},
		fields=["restaurant_brand", "is_default", "sequence_id"],
		order_by="sequence_id asc",
	)
	result = []
	for row in rows:
		if allowed is not None and row.restaurant_brand not in allowed:
			continue
		brand = frappe.db.get_value("Restaurant Brand", row.restaurant_brand,
			["title", "enabled", "pos_rounding_method"], as_dict=True)
		if brand and brand.enabled:
			result.append({"name": row.restaurant_brand, "title": brand.title,
				"pos_rounding_method": brand.pos_rounding_method or "Nearest", "is_default": bool(row.is_default)})
	return result


def get_order_types(store_name):
	allowed = get_pos_user_scope_values("order_type")
	rows = frappe.get_all(
		"Store Order Type Tax",
		filters={"parent": store_name, "parenttype": "Store"},
		fields=["order_type", "sales_taxes_and_charges_template"],
	)
	result = []
	for row in rows:
		if allowed is not None and row.order_type not in allowed:
			continue
		order_type = frappe.db.get_value(
			"Order Type", row.order_type, ["title", "enabled", "sequence_id", "require_external_reference"], as_dict=True
		)
		if order_type and order_type.enabled:
			result.append({"name": row.order_type, "title": order_type.title, "sequence_id": order_type.sequence_id,
				"require_external_reference": bool(order_type.require_external_reference),
				"tax_template": row.sales_taxes_and_charges_template})
	return sorted(result, key=lambda row: (row["sequence_id"], row["title"]))


def get_menu_category_ids(brand_name):
	from rms.rms.doctype.pos_order.pos_order import brand_menu_categories

	return sorted(brand_menu_categories(brand_name))


def cashier_printer_settings():
	return frappe.db.get_value("POS User", {"user": frappe.session.user, "enabled": 1},
		["default_printer", "can_change_printer"], as_dict=True) or frappe._dict()


@frappe.whitelist(methods=["POST"])
def set_default_printer(store, printer=None):
	from rms.rms.doctype.pos_user.pos_user import validate_default_printer

	require_pos_role()
	assert_store_access(store)
	account = frappe.db.get_value("POS User", {"user": frappe.session.user, "enabled": 1},
		["name", "can_change_printer"], as_dict=True, for_update=True)
	if not account or not account.can_change_printer:
		frappe.throw(_("You do not have permission to change your printer."), frappe.PermissionError)
	if printer is not None and not isinstance(printer, str):
		frappe.throw(_("Choose a receipt printer."))
	validate_default_printer(printer)
	frappe.db.set_value("POS User", account.name, "default_printer", printer or None)
	return get_pos_context(store)


def _letterhead_logo(letterhead):
	if not letterhead:
		return None
	header = frappe.db.get_value("Letter Head", letterhead, ["source", "image", "content", "disabled"], as_dict=True)
	if not header or header.disabled:
		return None
	if header.source == "Image" and header.image:
		return header.image
	if header.content:
		from bs4 import BeautifulSoup

		image = BeautifulSoup(header.content, "html.parser").find("img", src=True)
		if image:
			return image["src"].strip() or None
	return None


@frappe.whitelist()
def get_pos_context(store):
	from rms import local_print

	require_pos_role()
	store_doc = assert_store_access(store)
	profile_name = get_pos_profile_for_store(store_doc.name)
	if not profile_name:
		frappe.throw(_("Set a POS Profile on the Store or assign one to this POS User."))
	profile = frappe.get_doc("POS Profile", profile_name)
	cashier = cashier_printer_settings()
	profile_printer = profile.get("rms_receipt_printer")
	linked = current_printer()
	printer = linked or cashier.default_printer or profile_printer
	fields = ["name", "rms_delivery_channel as channel", "printer_name as queue_name"]
	if cashier.can_change_printer and not linked:
		printer_choices = frappe.get_all("Network Printer Settings", fields=[*fields, "name as title"], order_by="name asc")
		selected_printer = next((row for row in printer_choices if row.name == printer), None)
	else:
		printer_choices = None
		selected_printer = frappe.db.get_value("Network Printer Settings", printer, fields, as_dict=True) if printer else None
	company = frappe.db.get_value("Company", profile.company, ["default_currency", "default_letter_head"], as_dict=True) or frappe._dict()
	return {
		"pos_profile": profile.name,
		"allow_partial_payment": bool(profile.allow_partial_payment),
		"auto_receipt": bool(profile.get("rms_auto_receipt") and (
			printer or local_print.selected()
		)),
		"default_printer": linked or cashier.default_printer,
		"profile_printer": profile_printer,
		"workstation_usb": bool(selected_printer and selected_printer.channel == "Workstation USB"),
		"receipt_printer": selected_printer,
		"printer_choices": printer_choices,
		"can_create_item": bool(get_pos_capabilities()["can_create_retail_items"] and frappe.has_permission("Item","create") and frappe.has_permission("Selling Product","create")),
		"customer": profile.customer,
		"selling_price_list": profile.selling_price_list,
		"payments": [{"mode_of_payment": row.mode_of_payment, "default": row.default,
			"type": frappe.db.get_value("Mode of Payment", row.mode_of_payment, "type")}
			for row in profile.payments],
		"manual_discount_scope": store_doc.manual_discount_scope or "Net Total",
		"company": profile.company,
		"company_logo": _letterhead_logo(company.default_letter_head),
		"currency": company.default_currency,
	}


@frappe.whitelist()
def get_bootstrap(store=None, allow_store_fallback=0):
	require_pos_role()
	permissions = get_pos_capabilities()
	from arab_streaming.streaming.ownership import can_operate_branch

	store_rows = frappe.get_all("Store", filters={"enabled": 1}, fields=["name", "title", "store_code", "streaming_branch"])
	# A successful bootstrap must not contain frappe.throw messages from stores
	# that were merely excluded from the selector.
	allowed_stores = [row for row in store_rows if can_operate_branch(row.get("streaming_branch"))
		and _user_has_store_access(frappe.session.user, row.name)]
	allowed_names = {row.name for row in allowed_stores}
	default_store = get_default_pos_store(allowed_stores)
	selection_reset = False

	if not store:
		active_session = get_user_session()
		store = active_session.store if active_session and active_session.store in allowed_names else default_store
	elif store not in allowed_names and cint(allow_store_fallback):
		# Only selection/navigation falls back. Every operational API still uses
		# assert_store_access and cannot operate the excluded store.
		store = default_store
		selection_reset = True
	if store:
		assert_store_access(store)
		store_row = frappe.db.get_value("Store", store, ["name", "title", "store_code", "pos_profile", "operating_day_end"], as_dict=True)
		session = get_user_session(store)
		return {
			"stores": allowed_stores,
			"default_store": default_store,
			"store": store_row,
			"brands": get_brands(store),
			"order_types": get_order_types(store),
			"session": serialize_session(session) if session else None,
			"drawer": opening_drawer(store) if not session else None,
			"pending_closings": pending_closings(store),
			"currency": frappe.db.get_value("Company", frappe.db.get_value("Store", store, "company"), "default_currency"),
			"permissions": permissions,
			"store_selection_reset": selection_reset,
		}
	return {"stores": allowed_stores, "default_store": default_store,
		"store": None, "session": None, "permissions": permissions, "store_selection_reset": selection_reset}


def opening_drawer(store):
	"""Show which drawer this link opens and the cash its last shift left there."""
	from rms.registers import current_device
	from rms.treasury import drawer_summary

	device = current_device()
	return visible_drawer(drawer_summary(treasury=device.treasury)) if device and device.store == store else None


def visible_drawer(drawer):
	"""The cash the last shift left is an expected amount, so it follows the same permission."""
	if drawer and not get_pos_capabilities().get("can_view_expected_amounts"):
		drawer.pop("carried", None)
	return drawer


def serialize_session(session):
	"""Include a staff display name in the POS bootstrap payload."""
	data = session.as_dict()
	linked = current_printer()
	data["receipt_printer"] = linked or cashier_printer_settings().default_printer or frappe.db.get_value("POS Profile", session.pos_profile, "rms_receipt_printer")
	from rms.local_print import selected
	data["local_usb"] = not linked and selected(data["receipt_printer"])
	from rms.treasury import drawer_summary
	data["drawer"] = visible_drawer(drawer_summary(session))
	if not get_pos_capabilities().get("can_view_expected_amounts"):
		for row in data.get("payments") or []:
			row.pop("expected_amount", None)
			row.pop("difference", None)
	data["user_full_name"] = frappe.db.get_value("User", session.user, "full_name") or session.user
	return data


def get_default_pos_store(allowed_stores, user=None):
	"""Choose the assigned default Store, falling back to the first permitted Store."""
	if not allowed_stores:
		return None
	user = user or frappe.session.user
	pos_user = get_active_pos_user(user)
	if pos_user:
		preferred = frappe.db.get_value("POS User Store", {
			"parent": pos_user, "parenttype": "POS User", "default_store": 1,
		}, "store")
		allowed_names = {row.name for row in allowed_stores}
		if preferred in allowed_names:
			return preferred
	return allowed_stores[0].name


def _catalog_rows(store, brand, order_type, category=None, search=None, limit=100, include_descendants=1,
		full_menu=0, scan_snapshot=False):
	require_pos_role()
	assert_store_access(store)
	if brand not in {row["name"] for row in get_brands(store)}:
		frappe.throw(_("Choose a Brand assigned to this Store."))
	if order_type not in {row["name"] for row in get_order_types(store)}:
		frappe.throw(_("Choose an Order Type enabled for this Store."))

	brand_category_ids = get_menu_category_ids(brand)
	category_ids = set(brand_category_ids)
	if category and category not in category_ids:
		frappe.throw(_("Product Category is not available on a Menu for this Brand."))
	if not category_ids:
		return []
	option_parents = frappe.get_all("Selling Product", filters={
		"enabled": 1, "has_options": 1, "product_category": ["in", list(brand_category_ids)],
	}, pluck="name")
	option_products = set(frappe.get_all("Selling Product Option", filters={
		"parent": ["in", option_parents], "parenttype": "Selling Product",
	}, pluck="option_product")) if option_parents else set()
	if category and not cint(include_descendants):
		category_ids = {category}
	elif category:
		bounds = frappe.db.get_value("Product Category", category, ["lft", "rgt"], as_dict=True)
		if bounds:
			category_ids = set(category_ids) & set(frappe.get_all("Product Category", filters={
				"lft": [">=", bounds.lft], "rgt": ["<=", bounds.rgt], "enabled": 1,
			}, pluck="name"))
		if not category_ids:
			return []
	filters = {"enabled": 1, "product_category": ["in", list(category_ids)]}
	or_filters = None
	barcode_items = set()
	if search:
		search = str(search).strip()[:80]
		barcode_items = set(frappe.get_all("Item Barcode", filters={"barcode": search}, pluck="parent"))
		pattern = "%" + search.replace("%", "\\%").replace("_", "\\_") + "%"
		or_filters = [{"title": ["like", pattern]}, {"item": ["like", pattern]}]
		description_matches = frappe.get_all("Item", filters={"description": ["like", pattern], "disabled": 0}, pluck="name", limit_page_length=200)
		if description_matches:
			or_filters.append({"item": ["in", description_matches]})
		if barcode_items:
			or_filters.append({"item": ["in", list(barcode_items)]})
	products = frappe.get_all(
		"Selling Product",
		filters=filters,
		or_filters=or_filters,
		fields=["name", "title", "product_category", "image", "item", "selling_price", "uom", "sequence_id", "has_options", "is_modifier", "can_be_sold_separately"],
		order_by="sequence_id asc, title asc",
		# The register filters a complete, scoped menu locally; ordinary searches stay bounded.
		limit_page_length=0 if cint(full_menu) else min(max(int(limit), 1), 200),
	)
	children = {field: {} for field in ('selling_prices', 'store_availability', 'store_order_type_exclusions')}
	names = [row.name for row in products if (scan_snapshot or row.name not in option_products) and not (row.is_modifier and not row.can_be_sold_separately)]
	if not names:
		return []
	for field, doctype, fields in (
		('selling_prices', 'Selling Product Price Rule', ['parent','name','priority','store','order_type','restaurant_brand','selling_price']),
		('store_availability', 'Selling Product Store Availability', ['parent','store']),
		('store_order_type_exclusions', 'Selling Product Store Order Type Exclusion', ['parent','store','order_type']),
	):
		for row in frappe.get_all(doctype, filters={'parent':['in',names], 'parenttype':'Selling Product', 'parentfield':field}, fields=fields):
			children[field].setdefault(row.parent, []).append(row)
	category_titles = {row.name: row.title for row in frappe.get_all('Product Category', filters={'name':['in',list(category_ids)]}, fields=['name','title'])}
	price_lists = {}
	currency = None
	result = []
	for product in products:
		# Option products are selected from their parent product's option dialog.
		if product.name in option_products and not scan_snapshot:
			continue
		if product.is_modifier and not product.can_be_sold_separately:
			continue
		doc = frappe.get_doc(dict(doctype='Selling Product', **product,
			**{field: by_parent.get(product.name, []) for field, by_parent in children.items()}))
		availability = [row for row in doc.store_availability if row.store == store]
		if doc.store_availability and not availability:
			continue
		if any(row.store == store and row.order_type == order_type for row in doc.store_order_type_exclusions):
			continue
		price = None
		if scan_snapshot and not doc.has_options:
			# The scan snapshot loads dated item rates for all these lists in one query.
			rule = doc.matching_price_rule(store, order_type, brand)
			if rule or doc.selling_price is not None:
				conditions = {field: rule.get(field) or "" for field in ("store", "order_type", "restaurant_brand")} if rule else {}
				key = tuple(conditions.items())
				if key not in price_lists:
					currency = currency or doc.get_price_currencies(store)[0]
					price_lists[key] = doc.get_price_list_name(conditions, currency)
				price = {"selling_price": rule.selling_price if rule else doc.selling_price, "price_list": price_lists[key]}
		elif not doc.has_options:
			price = doc.resolve_price(store, order_type, brand, strict=False)
		category_title = category_titles.get(product.product_category)
		must_be_whole_number = frappe.get_cached_value("UOM", product.uom, "must_be_whole_number") if product.uom else 0
		result.append({**{key: value for key, value in product.items() if key not in ("item", "selling_price")}, **({"option_only": product.name in option_products} if scan_snapshot else {}), "category_title": category_title, "barcode_match": product.item in barcode_items,
			"must_be_whole_number": bool(must_be_whole_number), "price": price["selling_price"] if price else None,
			"price_list": price["price_list"] if price else None})
	return result


@frappe.whitelist()
def get_product_configuration(product, store, brand, order_type):
	require_pos_role()
	assert_store_access(store)
	if brand not in {row["name"] for row in get_brands(store)}:
		frappe.throw(_("Choose a Brand assigned to this Store."))
	if order_type not in {row["name"] for row in get_order_types(store)}:
		frappe.throw(_("Choose an Order Type enabled for this Store."))
	doc = frappe.get_doc("Selling Product", product)
	if not doc.enabled:
		frappe.throw(_("Selling Product is disabled."))
	options = []
	for row in doc.option_products:
		option = frappe.db.get_value("Selling Product", row.option_product, ["title", "enabled", "has_options"], as_dict=True)
		if option and option.enabled:
			price = frappe.get_doc("Selling Product", row.option_product).resolve_price(store, order_type, brand, strict=False)
			options.append({"name": row.option_product, "title": option.title, "attribute_value": getattr(row, "attribute_value", None), "sequence_id": row.sequence_id,
				"has_options": bool(option.has_options),
				"price": None if option.has_options else price["selling_price"] if price else None,
				"price_list": price["price_list"] if price else None})

	groups = []
	for row in doc.modifier_groups:
		group = frappe.db.get_value("Modifier Group", row.modifier_group, ["title", "enabled", "allow_collapse", "collapsed_by_default", "allow_multiple_selections", "min_selections", "max_selections"], as_dict=True)
		if not group or not group.enabled:
			continue
		choices = []
		for option in doc.modifier_options:
			if option.modifier_group != row.modifier_group:
				continue
			product_info = frappe.db.get_value("Selling Product", option.modifier_product, ["title", "enabled", "is_modifier"], as_dict=True)
			if product_info and product_info.enabled and product_info.is_modifier:
				choices.append({"name": option.modifier_product, "title": product_info.title, "cost": option.cost,
					"selling_price": option.selling_price or 0, "sequence_id": option.sequence_id})
		groups.append({"name": row.modifier_group, "title": group.title, "allow_collapse": bool(group.allow_collapse),
			"allow_multiple_selections": allows_multiple_selections(group, row),
			"min_selections": get_minimum_selections(row, group.min_selections),
			"max_selections": get_maximum_selections(group, row),
			"collapsed_by_default": bool(group.collapsed_by_default), "sequence_id": row.sequence_id,
			"options": sorted(choices, key=lambda option: (option["sequence_id"], option["title"]))})
	product_price = None if doc.has_options else doc.resolve_price(store, order_type, brand, strict=False)
	must_be_whole_number = frappe.get_cached_value("UOM", doc.uom, "must_be_whole_number") if doc.uom else 0
	return {"name": doc.name, "title": doc.title, "option_attribute": getattr(doc, "option_attribute", None), "uom": doc.uom,
		"must_be_whole_number": bool(must_be_whole_number), "has_options": bool(doc.has_options),
		"price": product_price["selling_price"] if product_price else None,
		"options": sorted(options, key=lambda option: (option["sequence_id"], option["title"])),
		"modifier_groups": sorted(groups, key=lambda group: (group["sequence_id"], group["title"]))}


@frappe.whitelist()
def get_customers(search=None, limit=30, start=0):
	require_pos_role()
	search = str(search or "").strip()[:140]
	return frappe.db.sql("""
		select customer.name, customer.customer_name, customer.mobile_no
		from `tabCustomer` customer
		where customer.disabled = 0 and (
			customer.name like %(search)s or customer.customer_name like %(search)s
			or customer.mobile_no like %(search)s
			or exists (
				select 1 from `tabDynamic Link` link
				inner join `tabContact Phone` phone on phone.parent = link.parent
					and phone.parenttype = 'Contact'
				where link.parenttype = 'Contact' and link.link_doctype = 'Customer'
					and link.link_name = customer.name and phone.phone like %(search)s
			)
		)
		order by customer.customer_name, customer.name
		limit %(limit)s offset %(start)s
	""", {"search": f"%{search}%", "limit": min(max(int(limit), 1), 50),
		"start": max(int(start), 0)}, as_dict=True)


@frappe.whitelist()
def create_customer(customer_name, mobile_no, store, additional_phones=None, address=None, addresses=None):
	require_pos_role()
	assert_store_access(store)
	customer_name = str(customer_name or "").strip()
	mobile_no = str(mobile_no or "").strip()
	if not customer_name or not mobile_no:
		frappe.throw(_("Customer name and phone number are required."))
	if len(customer_name) > 140 or len(mobile_no) > 140:
		frappe.throw(_("Customer name and phone number must not exceed 140 characters."))
	if isinstance(additional_phones, str):
		try:
			additional_phones = frappe.parse_json(additional_phones) if additional_phones.strip() else None
		except ValueError:
			frappe.throw(_("Invalid phone numbers."))
	if additional_phones is not None and not isinstance(additional_phones, list):
		frappe.throw(_("Invalid phone numbers."))
	if len(additional_phones or []) > 9:
		frappe.throw(_("A customer can have up to ten phone numbers."))
	phones = [mobile_no]
	seen_phones = {re.sub(r"\D", "", mobile_no)}
	for phone in additional_phones or []:
		if not isinstance(phone, str) or len(phone) > 140:
			frappe.throw(_("Invalid phone number."))
		phone = phone.strip()
		key = re.sub(r"\D", "", phone)
		if key and key not in seen_phones:
			phones.append(phone)
			seen_phones.add(key)
	if isinstance(address, str):
		try:
			address = frappe.parse_json(address) if address.strip() else None
		except ValueError:
			frappe.throw(_("Invalid address."))
	if address is not None and not isinstance(address, dict):
		frappe.throw(_("Invalid address."))
	address_rows = _parse_customer_addresses(addresses)
	if address:
		address_rows.insert(0, address)
	address_rows = _validate_customer_addresses(address_rows)
	profile = get_pos_profile_for_store(store)
	default_customer = frappe.db.get_value("POS Profile", profile, "customer") if profile else None
	defaults = frappe.db.get_value("Customer", default_customer,
		["customer_group", "territory"], as_dict=True) if default_customer else None
	customer_group = (defaults or {}).get("customer_group") or frappe.db.get_single_value("Selling Settings", "customer_group")
	territory = (defaults or {}).get("territory") or frappe.db.get_single_value("Selling Settings", "territory")
	if not customer_group or not territory:
		frappe.throw(_("Set a default customer on this Store's POS Profile or configure the Selling Settings customer group and territory."))
	customer = frappe.get_doc({"doctype": "Customer", "customer_name": customer_name,
		"customer_type": "Individual", "mobile_no": mobile_no,
		"customer_group": customer_group, "territory": territory})
	# POS role and Store access above authorize this restricted creation flow.
	# ERPNext also creates the linked primary Contact from the supplied phone.
	customer.insert(ignore_permissions=True)
	if len(phones) > 1:
		contact = frappe.get_doc("Contact", customer.customer_primary_contact)
		for phone in phones[1:]:
			contact.add_phone(phone)
		contact.save(ignore_permissions=True)
	_add_customer_addresses(customer, store, address_rows)
	return {"name": customer.name, "customer_name": customer.customer_name, "mobile_no": customer.mobile_no}


def _parse_customer_addresses(addresses, error_message="Invalid addresses."):
	if isinstance(addresses, str):
		try:
			addresses = frappe.parse_json(addresses) if addresses.strip() else None
		except ValueError:
			frappe.throw(_(error_message))
	if addresses is not None and not isinstance(addresses, list):
		frappe.throw(_(error_message))
	return list(addresses or [])


def _validate_customer_addresses(addresses):
	validated = []
	for address in addresses:
		if not isinstance(address, dict):
			frappe.throw(_("Invalid address."))
		address_values = {}
		for field in ("address_line1", "address_line2", "city", "state"):
			value = address.get(field) or ""
			if not isinstance(value, str) or len(value) > 140:
				frappe.throw(_("Invalid address."))
			address_values[field] = value.strip()
		if not address_values["address_line1"] or not address_values["city"]:
			frappe.throw(_("Street address and city are required when adding an address."))
		validated.append(address_values)
	return validated


def _add_customer_addresses(customer, store, addresses):
	if addresses:
		company = frappe.db.get_value("Store", store, "company")
		country = frappe.db.get_value("Company", company, "country") if company else None
		country = country or frappe.db.get_default("country")
		if not country:
			frappe.throw(_("Set the Store company's country before adding customer addresses."))
		for address_values in addresses:
			is_primary = not customer.customer_primary_address
			customer_address = frappe.get_doc({"doctype": "Address", "address_title": customer.customer_name,
				"address_type": "Shipping", "country": country, "is_primary_address": int(is_primary),
				"is_shipping_address": int(is_primary), **address_values,
				"links": [{"link_doctype": "Customer", "link_name": customer.name}]})
			customer_address.insert(ignore_permissions=True)
			if is_primary:
				customer.db_set("customer_primary_address", customer_address.name)
				customer.customer_primary_address = customer_address.name


def _get_pos_customer(customer):
	doc = frappe.get_doc("Customer", customer)
	if doc.disabled:
		frappe.throw(_("This customer is disabled."))
	return doc


def _customer_linked_names(customer, parenttype):
	return frappe.get_all("Dynamic Link", filters={"parenttype": parenttype,
		"link_doctype": "Customer", "link_name": customer}, pluck="parent")


@frappe.whitelist()
def get_customer_details(customer, store):
	require_pos_role()
	assert_store_access(store)
	doc = _get_pos_customer(customer)
	contacts = _customer_linked_names(doc.name, "Contact")
	phone_rows = frappe.get_all("Contact Phone", filters={"parenttype": "Contact", "parent": ["in", contacts]},
		fields=["name", "parent as contact", "phone"], order_by="idx asc, name asc") if contacts else []
	primary_key = re.sub(r"\D", "", doc.mobile_no or "")
	default_phone = next((row for row in phone_rows if row.contact == doc.customer_primary_contact
		and re.sub(r"\D", "", row.phone) == primary_key), None)
	default_phone = default_phone or next((row for row in phone_rows if re.sub(r"\D", "", row.phone) == primary_key), None)
	if doc.mobile_no and not default_phone:
		default_phone = frappe._dict(phone=doc.mobile_no)
		phone_rows.insert(0, default_phone)
	default_phone = default_phone or (phone_rows[0] if phone_rows else None)
	for row in phone_rows:
		row["is_default"] = row is default_phone
	address_names = _customer_linked_names(doc.name, "Address")
	addresses = frappe.get_all("Address", filters={"name": ["in", address_names], "disabled": 0},
		fields=["name", "address_line1", "address_line2", "city", "state", "country", "is_primary_address"],
		order_by="is_primary_address desc, creation asc") if address_names else []
	default_address = next((row for row in addresses if row.name == doc.customer_primary_address), None)
	default_address = default_address or (addresses[0] if addresses else None)
	for row in addresses:
		row["is_default"] = row is default_address
	return {"name": doc.name, "customer_name": doc.customer_name, "mobile_no": doc.mobile_no,
		"phones": list(dict.fromkeys(row.phone for row in phone_rows if row.phone)),
		"phone_rows": phone_rows, "addresses": addresses}


def _exclusive_customer_link(doc, customer):
	return bool(doc.links) and all(row.link_doctype == "Customer" and row.link_name == customer for row in doc.links)


@frappe.whitelist()
def save_customer_details(customer_name, store, phones, addresses=None, customer=None):
	"""Save editable phone/address rows by their linked IDs, with explicit defaults.

	Omitted existing rows are retained. This editor does not delete saved records.
	"""
	require_pos_role()
	assert_store_access(store)
	phone_rows = _parse_customer_addresses(phones, error_message="Invalid phone numbers.")
	address_rows = _parse_customer_addresses(addresses)
	customer_name = str(customer_name or "").strip()
	if not customer_name or len(customer_name) > 140:
		frappe.throw(_("Enter a customer name of up to 140 characters."))
	if not phone_rows or len(phone_rows) > 50:
		frappe.throw(_("Enter between one and fifty phone numbers."))
	seen_phones, seen_ids = {}, set()
	for row in phone_rows:
		if not isinstance(row, dict) or not isinstance(row.get("phone"), str):
			frappe.throw(_("Invalid phone number."))
		if type(row.get("is_default", False)) not in (bool, int) or row.get("is_default", False) not in (0, 1):
			frappe.throw(_("Choose one default phone number."))
		row["phone"] = row["phone"].strip()
		key = re.sub(r"\D", "", row["phone"])
		if not key or len(row["phone"]) > 140:
			frappe.throw(_("Invalid phone number."))
		if key in seen_phones and (not row.get("name") or not seen_phones[key].get("name")):
			frappe.throw(_("Phone numbers must be unique."))
		seen_phones[key] = row
		if row.get("name"):
			if not isinstance(row["name"], str) or row["name"] in seen_ids:
				frappe.throw(_("Invalid phone number."))
			seen_ids.add(row["name"])
	if sum(row.get("is_default") is True or row.get("is_default") == 1 for row in phone_rows) != 1:
		frappe.throw(_("Choose one default phone number."))
	if address_rows and sum(isinstance(row, dict) and (row.get("is_default") is True
		or row.get("is_default") == 1) for row in address_rows) != 1:
		frappe.throw(_("Choose one default address."))
	for row in address_rows:
		if not isinstance(row, dict) or type(row.get("is_default", False)) not in (bool, int) or row.get("is_default", False) not in (0, 1):
			frappe.throw(_("Choose one default address."))
	validated_addresses = _validate_customer_addresses(address_rows)
	default_phone = next(row for row in phone_rows if row.get("is_default"))
	if not customer:
		if any(row.get("name") or row.get("contact") for row in phone_rows) or any(row.get("name") for row in address_rows):
			frappe.throw(_("Invalid customer contact details."), frappe.PermissionError)
		# The existing creation API retains its ten-number limit.
		ordered_addresses = [values for row, values in zip(address_rows, validated_addresses) if row.get("is_default")]
		ordered_addresses += [values for row, values in zip(address_rows, validated_addresses) if not row.get("is_default")]
		return create_customer(customer_name, default_phone["phone"], store,
			additional_phones=[row["phone"] for row in phone_rows if row is not default_phone], addresses=ordered_addresses)

	doc = _get_pos_customer(customer)
	contact_names = set(_customer_linked_names(doc.name, "Contact"))
	address_names = set(_customer_linked_names(doc.name, "Address"))
	contacts, changed_contacts, existing_addresses = {}, set(), {}
	# Validate ownership of every submitted row before changing any documents.
	for row in phone_rows:
		if not row.get("name"):
			if row.get("contact"):
				frappe.throw(_("Invalid customer contact details."), frappe.PermissionError)
			continue
		contact_name = row.get("contact")
		if not isinstance(contact_name, str) or contact_name not in contact_names:
			frappe.throw(_("This phone number does not belong to this customer."), frappe.PermissionError)
		if contact_name not in contacts:
			contacts[contact_name] = frappe.get_doc("Contact", contact_name)
		contact = contacts[contact_name]
		phone = next((phone for phone in contact.phone_nos if phone.name == row["name"]), None)
		if phone is None:
			frappe.throw(_("This phone number does not belong to this customer."), frappe.PermissionError)
		if phone.phone != row["phone"] and not _exclusive_customer_link(contact, doc.name):
			frappe.throw(_("This Contact is shared. Edit it from the Contact form."))
	for row in address_rows:
		if not row.get("name"):
			continue
		if not isinstance(row["name"], str) or row["name"] not in address_names or row["name"] in existing_addresses:
			frappe.throw(_("This address does not belong to this customer."), frappe.PermissionError)
		address = frappe.get_doc("Address", row["name"])
		if address.disabled or not _exclusive_customer_link(address, doc.name):
			frappe.throw(_("This address is disabled or shared. Edit it from the Address form."))
		existing_addresses[row["name"]] = address

	# New phone rows go to a dedicated primary Contact when the current one is shared.
	new_contact = None
	if any(not row.get("name") for row in phone_rows):
		target_name = doc.customer_primary_contact
		if target_name in contact_names and target_name not in contacts:
			contacts[target_name] = frappe.get_doc("Contact", target_name)
		target = contacts.get(target_name)
		if target is None or not _exclusive_customer_link(target, doc.name):
			new_contact = frappe.get_doc({"doctype": "Contact", "first_name": customer_name,
				"links": [{"link_doctype": "Customer", "link_name": doc.name}]})
			target = new_contact
	default_contact = None
	for row in phone_rows:
		if row.get("name"):
			contact = contacts[row["contact"]]
			phone = next(phone for phone in contact.phone_nos if phone.name == row["name"])
			if phone.phone != row["phone"]:
				phone.phone = row["phone"]
				changed_contacts.add(row["contact"])
		else:
			contact = target
			phone = contact.append("phone_nos", {"phone": row["phone"]})
			if contact is not new_contact:
				changed_contacts.add(contact.name)
		if row is default_phone:
			default_contact = contact
			if not _exclusive_customer_link(contact, doc.name):
				if doc.mobile_no != phone.phone or doc.customer_primary_contact != contact.name:
					frappe.throw(_("This Contact is shared. Set its default number from the Contact form."))
			else:
				for candidate in contact.phone_nos:
					candidate.is_primary_mobile_no = int(candidate is phone)
				if contact is not new_contact:
					changed_contacts.add(contact.name)
	if new_contact:
		# A non-default new Contact still needs a primary mobile for ERPNext.
		if new_contact is not default_contact:
			new_contact.phone_nos[0].is_primary_mobile_no = 1
		new_contact.insert(ignore_permissions=True)
	for name in changed_contacts:
		contacts[name].save(ignore_permissions=True)
	doc.customer_name = customer_name
	doc.mobile_no = default_phone["phone"]
	doc.customer_primary_contact = default_contact.name
	doc.save(ignore_permissions=True)
	if address_rows:
		company = frappe.db.get_value("Store", store, "company")
		country = frappe.db.get_value("Company", company, "country") if company else None
		country = country or frappe.db.get_default("country")
		default_address = None
		# Save the selected default last, so ERPNext clears previous preference flags.
		for row, values in sorted(zip(address_rows, validated_addresses), key=lambda pair: bool(pair[0].get("is_default"))):
			address = existing_addresses.get(row.get("name"))
			is_new = address is None
			if is_new:
				if not country:
					frappe.throw(_("Set the Store company's country before adding customer addresses."))
				address = frappe.get_doc({"doctype": "Address", "address_title": customer_name,
					"address_type": "Shipping", "country": country,
					"links": [{"link_doctype": "Customer", "link_name": doc.name}]})
			address.update(values)
			address.is_primary_address = int(bool(row.get("is_default")))
			address.is_shipping_address = address.is_primary_address
			if is_new:
				address.insert(ignore_permissions=True)
			else:
				address.save(ignore_permissions=True)
			if row.get("is_default"):
				default_address = address.name
		doc.db_set("customer_primary_address", default_address)
	return {"name": doc.name, "customer_name": doc.customer_name, "mobile_no": doc.mobile_no}


def get_session_cashier_names(session_names):
	if not session_names:
		return {}
	sessions = frappe.get_all("Cashier Session", filters={"name": ["in", session_names]}, fields=["name", "user"])
	user_names = list({row.user for row in sessions if row.user})
	users = {row.name: row.full_name for row in frappe.get_all("User", filters={"name": ["in", user_names]},
		fields=["name", "full_name"])} if user_names else {}
	return {row.name: users.get(row.user) or row.user for row in sessions}


@frappe.whitelist()
def open_session(store, opening_amounts=None):
	require_pos_action("can_checkout")
	store_doc = assert_store_access(store)
	existing_session = get_user_session(store_doc.name)
	if existing_session:
		assert_device(existing_session)
		return {**existing_session.as_dict(), "resumed": True}
	other_session = get_user_session(local_only=True)
	if other_session:
		frappe.throw(_("You already have an open cashier session at {0}. Return to that Store to continue it.").format(other_session.store))
	# Reject a wrong device or a busy drawer before creating any opening document.
	device = opening_device(store_doc.name)
	if device and device.treasury:
		from rms.treasury import lock_drawer

		lock_drawer(device.treasury)
	amounts = frappe.parse_json(opening_amounts or "{}")
	user_openings = frappe.get_all("POS Opening Entry", filters={
		"user": frappe.session.user, "status": "Open", "docstatus": 1,
	}, fields=["name", "pos_profile"], limit_page_length=0)
	from rms.streaming_policy import is_store_operated_locally

	# A replicated or historical Slave session is not this site's till. Its
	# Opening Entry must never be attached to a different local Store.
	user_openings = [row for row in user_openings if not (
		(session_store := frappe.db.get_value("Cashier Session", {"pos_opening_entry": row.name}, "store"))
		and not is_store_operated_locally(session_store)
	) and not _is_counted(row.name)]
	profile_name = get_pos_profile_for_store(store_doc.name, frappe.session.user)
	if user_openings:
		opening = next((row for row in user_openings if row.pos_profile == profile_name), None)
		if not opening:
			frappe.throw(_("Your POS Opening Entry {0} is already open on another POS Profile. Return to its Store or ask a manager to reconcile that register before opening another.").format(user_openings[0].name))
		opening_doc = frappe.get_doc("POS Opening Entry", opening.name)
		doc = create_cashier_session_for_opening(store_doc.name, profile_name, opening_doc, amounts)
		return {**doc.as_dict(), "resumed": True}
	profile_name = get_profile_for_new_session(store_doc, frappe.session.user)
	if not profile_name:
		frappe.throw(_("Set a POS Profile on the Store or assign one to this POS User."))
	profile = frappe.get_doc("POS Profile", profile_name)
	opening = frappe.get_doc({
		"doctype": "POS Opening Entry",
		"company": profile.company,
		"pos_profile": profile.name,
		"user": frappe.session.user,
		"posting_date": nowdate(),
		"period_start_date": now_datetime(),
		"balance_details": [
			{"mode_of_payment": row.mode_of_payment, "opening_amount": flt(amounts.get(row.mode_of_payment, 0))}
			for row in profile.payments
		],
	})
	opening.insert(ignore_permissions=True)
	opening.submit()
	doc = create_cashier_session_for_opening(store_doc.name, profile.name, opening, amounts)
	return doc.as_dict()


@frappe.whitelist()
def close_session(session_name, actual_amounts=None, reviewed_checkouts=None, deposit_amount=None, background=0):
	require_pos_role()
	doc = frappe.get_doc("Cashier Session", session_name, for_update=True)
	assert_store_access(doc.store)
	if doc.user != frappe.session.user:
		frappe.throw(_("This Cashier Session belongs to another User."), frappe.PermissionError)
	assert_device(doc)
	actual_amounts = _normalize_actual_amounts(
		actual_amounts,
		[row.mode_of_payment for row in doc.payments],
	)
	from rms.treasury import is_cash, normalize_deposit
	deposit = normalize_deposit(doc, sum(amount for method, amount in actual_amounts.items() if is_cash(method)), deposit_amount)
	if doc.pos_closing_entry:
		if any(flt(row.actual_amount) != actual_amounts[row.mode_of_payment] for row in doc.payments):
			frappe.throw(_("The tender counts for this closing entry have already been recorded."))
		if deposit_amount is not None and flt(doc.deposit_amount, 2) != deposit:
			frappe.throw(_("The amount handed to the main safe has already been recorded for this shift."))
		if doc.status == "Closed":
			return {"name": doc.name, "status": doc.status, "pos_closing_entry": doc.pos_closing_entry, "closed_at": doc.closed_at}
	else:
		if doc.status == "Open":
			doc.begin_closing(frappe.parse_json(reviewed_checkouts) if reviewed_checkouts else None)
		for row in doc.payments:
			row.actual_amount = actual_amounts[row.mode_of_payment]
		doc.deposit_amount = deposit
		doc.save(ignore_permissions=True)

	if not doc.pos_closing_entry:
		from erpnext.accounts.doctype.pos_closing_entry.pos_closing_entry import make_closing_entry_from_opening

		opening = frappe.get_doc("POS Opening Entry", doc.pos_opening_entry)
		actor = frappe.session.user
		try:
			frappe.set_user("Administrator")
			closing = make_closing_entry_from_opening(opening)
			from rms.api.retail_credit import include_preposted_sales_in_closing
			include_preposted_sales_in_closing(closing, doc.name)
		finally:
			frappe.set_user(actor)
		closing.posting_date = nowdate()
		for row in doc.payments:
			closing_row = next((item for item in closing.payment_reconciliation if item.mode_of_payment == row.mode_of_payment), None)
			if not closing_row:
				closing_row = closing.append("payment_reconciliation", {"mode_of_payment": row.mode_of_payment})
			closing_row.opening_amount = flt(row.opening_amount)
			closing_row.expected_amount = flt(row.expected_amount)
			closing_row.closing_amount = flt(row.actual_amount)
			closing_row.difference = flt(row.actual_amount) - flt(row.expected_amount)
		closing.insert(ignore_permissions=True)
		doc.pos_closing_entry = closing.name
		doc.save(ignore_permissions=True)
		# ERPNext rolls back its transaction on merge failure. Preserve the
		# counts and linked draft, then lock again before attempting submission.
		frappe.db.commit()
		doc = frappe.get_doc("Cashier Session", session_name, for_update=True)
	if cint(background) and doc.status == "Closing":
		# The count is final, so settle the drawer now and let the next shift start.
		doc.hand_over()
		doc.save(ignore_permissions=True)
		_queue_closing(doc.name)
		return {"name": doc.name, "status": "Closing", "pos_closing_entry": doc.pos_closing_entry, "queued": True}
	return _submit_closing(session_name)


def _submit_closing(session_name):
	"""Consolidate a counted shift. Safe to repeat after a failure."""
	doc = frappe.get_doc("Cashier Session", session_name, for_update=True)
	closing = frappe.get_doc("POS Closing Entry", doc.pos_closing_entry, for_update=True)
	if closing.docstatus == 0:
		closing.flags.ignore_permissions = True
		try:
			actor = frappe.session.user
			try:
				frappe.set_user("Administrator")
				closing.submit()
			finally:
				frappe.set_user(actor)
		except Exception:
			closing.reload()
			if closing.status != "Failed":
				raise
	elif closing.status == "Failed":
		try:
			closing.retry()
		except Exception:
			closing.reload()
			if closing.status != "Failed":
				raise
		closing.reload()

	if closing.status == "Submitted" and frappe.db.get_value("POS Opening Entry", doc.pos_opening_entry, "status") == "Closed":
		doc = frappe.get_doc("Cashier Session", session_name, for_update=True)
		if doc.status != "Closed":
			doc.finish_closing()
	else:
		return {"name": doc.name, "status": "Closing", "pos_closing_entry": closing.name,
			"closing_status": closing.status, "message": _("Invoice consolidation is still processing or needs attention.")}
	return {"name": doc.name, "status": doc.status, "pos_closing_entry": closing.name, "closed_at": doc.closed_at}


def _queue_closing(session_name):
	frappe.enqueue("rms.api.pos.finish_queued_closing", queue="default", session_name=session_name,
		job_id=f"rms_shift_close::{session_name}", deduplicate=True, enqueue_after_commit=True)


def finish_queued_closing(session_name):
	if frappe.db.get_value("Cashier Session", session_name, "status") == "Closing":
		_submit_closing(session_name)


def recover_queued_closings():
	"""Finish shifts that ERPNext consolidated later, and requeue lost jobs.

	A closing that failed keeps its error until the cashier or a manager retries it.
	"""
	from rms.streaming_policy import is_store_operated_locally

	for row in frappe.get_all("Cashier Session", filters={"status": "Closing", "closed_at": ["is", "set"]},
			fields=["name", "store", "pos_closing_entry"]):
		if not is_store_operated_locally(row.store):
			continue
		closing = frappe.db.get_value("POS Closing Entry", row.pos_closing_entry,
			["docstatus", "status", "error_message"], as_dict=True)
		if closing and (closing.status == "Submitted" or (closing.docstatus == 0 and not closing.error_message)):
			_queue_closing(row.name)


def pending_closings(store):
	"""This cashier's counted shifts that are still being consolidated."""
	rows = frappe.get_all("Cashier Session", filters={"user": frappe.session.user, "store": store,
		"status": "Closing", "closed_at": ["is", "set"]}, fields=["name", "pos_closing_entry"], order_by="closed_at")
	for row in rows:
		closing = frappe.db.get_value("POS Closing Entry", row.pop("pos_closing_entry", None),
			["status", "error_message"], as_dict=True) or {}
		row["failed"] = closing.get("status") == "Failed" or bool(closing.get("error_message"))
		row["error"] = closing.get("error_message")
	return rows


@frappe.whitelist(methods=["POST"])
def retry_closing(session_name):
	require_pos_role()
	doc = frappe.get_doc("Cashier Session", session_name)
	assert_store_access(doc.store)
	if doc.user != frappe.session.user:
		frappe.throw(_("This Cashier Session belongs to another User."), frappe.PermissionError)
	if doc.status == "Closing" and doc.closed_at:
		_queue_closing(doc.name)


def _normalize_actual_amounts(values, payment_methods):
	values = frappe.parse_json(values or "{}")
	if not isinstance(values, dict):
		frappe.throw(_("Enter one actual amount for every payment method configured on this session."))
	methods = list(payment_methods)
	missing = [method for method in methods if method not in values]
	if missing:
		frappe.throw(_("Enter an actual amount for {0}.").format(missing[0]))
	if set(values) != set(methods):
		frappe.throw(_("Only payment methods configured on this session can be counted."))

	amounts = {}
	for method in methods:
		value = values[method]
		if value is None or isinstance(value, bool) or (isinstance(value, str) and not value.strip()):
			frappe.throw(_("Enter an actual amount for {0}.").format(method))
		try:
			amount = Decimal(str(value))
		except (InvalidOperation, ValueError, TypeError):
			frappe.throw(_("Enter a valid non-negative amount for {0}.").format(method))
		if not amount.is_finite() or amount < 0:
			frappe.throw(_("Enter a valid non-negative amount for {0}.").format(method))
		amounts[method] = flt(amount)
	return amounts


def can_view_all_invoices():
	"""Whether the caller sees every cashier's invoices, not only those of their own shifts."""
	return bool(get_pos_capabilities().get("can_view_all_invoices"))


def can_view_session_invoices(session_name):
	return can_view_all_invoices() or (
		frappe.db.get_value("Cashier Session", session_name, "user") == frappe.session.user
	)


def get_invoice_session(invoice_name):
	"""Return the Cashier Session that sold an invoice, for direct and order sales."""
	session = frappe.db.get_value("POS Invoice", invoice_name, "rms_retail_session")
	if session:
		return session
	order = get_pos_order_for_invoice(invoice_name, ["cashier_session"])
	return order and order.cashier_session


def get_pos_sales_history_filters(store, user, roles, session_names, view_all=False):
	filters = {"store": store, "status": "Paid", "pos_invoice": ["is", "set"]}
	if user != "Administrator" and not POS_ROLES & set(roles):
		frappe.throw(_("You are not allowed to view POS sales history."), frappe.PermissionError)
	if view_all:
		return filters
	if not session_names:
		return None
	filters["cashier_session"] = ["in", session_names]
	return filters


@frappe.whitelist()
def get_pos_sales_history(store, limit=50):
	require_pos_action("can_view_sales_history")
	assert_store_access(store)
	user = frappe.session.user
	roles = set(frappe.get_roles(user))
	session_names = frappe.get_all("Cashier Session", filters={"store": store, "user": user}, pluck="name")
	filters = get_pos_sales_history_filters(store, user, roles, session_names, can_view_all_invoices())
	if filters is None:
		return []
	orders = frappe.get_all("POS Order", filters=filters,
		fields=["name", "pos_invoice", "cashier_session", "order_type", "restaurant_brand", "grand_total", "modified"],
		order_by="modified desc", limit_page_length=min(max(int(limit or 50), 1), 100))
	orders = [row for row in orders if is_pos_scope_allowed("brand", row.restaurant_brand)
		and is_pos_scope_allowed("order_type", row.order_type)]
	for order in orders:
		order["cashier"] = frappe.db.get_value("Cashier Session", order.cashier_session, "user")
		order["invoice_status"] = frappe.db.get_value("POS Invoice", order.pos_invoice, "status")
	from rms.api.thermal_print import settings
	from rms.local_print import invoice_slip
	if get_pos_capabilities().get("can_reprint_receipts"):
		for row in orders:
			session = frappe.get_doc("Cashier Session", row["cashier_session"])
			config = settings(session.pos_profile)
			if config and config.local_usb:
				row["local_receipt"] = invoice_slip(frappe.get_doc("POS Invoice", row["pos_invoice"]), session)
	return orders


@frappe.whitelist()
def get_pos_invoice_print_html(order_name, invoice_name=None):
	invoice = receipt_source(order_name, invoice_name)[0]
	actor = frappe.session.user
	try:
		frappe.set_user("Administrator")
		from rms.api.retail_devices import print_receipt
		return print_receipt(invoice)
	finally:
		frappe.set_user(actor)


def receipt_source(order_name, invoice_name, lookup=False):
	if lookup:
		require_pos_role()
	else:
		require_pos_action("can_reprint_receipts")
	if order_name == invoice_name:
		from rms.api.retail_invoice import read_receipt
		invoice, session = read_receipt(invoice_name)
		return invoice, session.name, None
	order = frappe.get_doc("POS Order", order_name, for_update=True)
	assert_store_access(order.store)
	require_order_scope(order)
	invoice_name = invoice_name or order.pos_invoice
	if not invoice_name or invoice_name != order.pos_invoice:
		frappe.throw(_("Only a paid POS sale can be reprinted."))
	if not can_view_session_invoices(order.cashier_session):
		frappe.throw(_("You can only reprint receipts from your own cashier sessions."), frappe.PermissionError)
	invoice = frappe.get_doc("POS Invoice", invoice_name)
	if invoice.docstatus != 1:
		frappe.throw(_("Only a submitted POS Invoice can be reprinted."))
	return invoice, order.cashier_session, order


def validate_void_waste_flag(value):
	if value not in (None, 0, 1, "0", "1", False, True):
		frappe.throw(_("Choose a valid Waste option."))
	return int(value in (1, "1", True))


def get_pos_discount_approvers(store, exclude_user=None, discount=True):
	users = frappe.get_all("User", filters={"enabled": 1}, fields=["name", "full_name"], order_by="full_name asc")
	approvers = []
	for user in users:
		if user.name == exclude_user:
			continue
		roles = set(frappe.get_roles(user.name))
		if roles & {"POS Manager", "System Manager"} and _user_has_store_access(user.name, store) and (not discount or get_pos_capabilities(user.name)["can_approve_discount"]):
			approvers.append({"user": user.name, "full_name": user.full_name or user.name})
	return approvers


def validate_payment_change(payment_rows, expected_total):
	"""Accept over-tender on any payment method and return the change due."""
	paid_total = sum(flt(row.get("amount")) for row in payment_rows)
	change_amount = max(0, paid_total - flt(expected_total))
	if flt(paid_total, 2) < flt(expected_total, 2):
		frappe.throw(_("Payment amounts must cover the displayed Grand Total."))
	return paid_total, change_amount


def allocate_change_to_order_payments(payment_rows, change_amount, cash_methods=()):
	"""Net tender rows stored on POS Order so they balance after invoice change is returned."""
	amounts = [flt(row.get("amount")) for row in payment_rows]
	change_left = flt(change_amount)
	priority = [index for index, row in enumerate(payment_rows) if row.get("mode_of_payment") in cash_methods]
	priority.extend(index for index, row in enumerate(payment_rows) if row.get("mode_of_payment") not in cash_methods)
	for index in priority:
		deduction = min(amounts[index], change_left)
		amounts[index] = max(0, amounts[index] - deduction)
		change_left = max(0, change_left - deduction)
		if change_left <= 0.005:
			break
	return [{**row, "amount": amount} for row, amount in zip(payment_rows, amounts) if amount > 0.005]


def get_returnable_sale_items(invoice_name, session=None, *, explain_deadline=False):
	from rms.rms.doctype.pos_return.pos_return import POSReturn, return_window_closed
	from rms.stock import source_tracking

	session = session or get_user_session()
	if not session or session.status != "Open":
		return []
	invoice = frappe.db.get_value("POS Invoice", invoice_name, ["docstatus", "is_return", "posting_date"], as_dict=True)
	if not invoice or invoice.docstatus != 1 or invoice.is_return:
		return []
	order = get_pos_order_for_invoice(invoice_name, ["status", "store", "restaurant_brand", "order_type"])
	if (not order or order.status != "Paid" or order.store != session.store
			or not is_pos_scope_allowed("brand", order.restaurant_brand)
			or not is_pos_scope_allowed("order_type", order.order_type)):
		return []
	if return_window_closed(session.store, invoice.posting_date, explain=explain_deadline):
		return []
	rows = frappe.get_all("POS Invoice Item", filters={"parent": invoice_name, "parenttype": "POS Invoice"},
		fields=["name", "item_code", "qty", "rate", "amount", "warehouse", "uom", "batch_no", "serial_no", "serial_and_batch_bundle", "rms_pos_order_item"], order_by="idx asc")
	result = []
	for row in rows:
		if not order.get("direct"):
			if not row.rms_pos_order_item:
				continue
			order_item = frappe.db.get_value("POS Order Item", row.rms_pos_order_item,
				["parent", "item", "modifiers"], as_dict=True)
			if not order_item:
				continue
			modifier_items = {item.get("item") for item in parse_json_rows(order_item.modifiers)}
			if order_item.item != row.item_code and row.item_code not in modifier_items:
				continue
		reserved = POSReturn.get_reserved_qty(row.name)
		remaining = flt(row.qty) - reserved
		if remaining > 0:
			row.update({"qty": remaining, "sold_qty": row.qty, "returned_qty": reserved,
				"title": frappe.db.get_value("Item", row.item_code, "item_name"),
				"must_be_whole_number": bool(frappe.db.get_value("UOM", row.uom, "must_be_whole_number"))})
			row.batches, row.serials = source_tracking(row)
			result.append(row)
	return result


def get_pos_order_for_invoice(invoice_name, fields=None):
	direct = frappe.db.get_value("POS Invoice", invoice_name,
		["rms_retail_session","rms_retail_brand","rms_retail_type","docstatus"], as_dict=True)
	if direct and direct.rms_retail_session:
		return frappe._dict(store=frappe.db.get_value("Cashier Session",direct.rms_retail_session,"store"),
			status="Paid" if direct.docstatus==1 else "Draft", restaurant_brand=direct.rms_retail_brand,
			order_type=direct.rms_retail_type, direct=True)
	order_name = frappe.db.get_value("POS Order", {"pos_invoice": invoice_name}, "name")
	if not order_name:
		return None
	return frappe.db.get_value("POS Order", order_name, fields or ["name"], as_dict=True)


@frappe.whitelist(methods=["POST"])
def request_pos_return(source_pos_invoice, items, payments, action_reason=None,
		approval_approver=None, approval_password=None, approval_code=None, comment="", approval_request_only=False,
		return_outcome="Refund", request_id=None, expected_reduction=None, retail_approval_request: dict | None = None):
	require_pos_role()
	from rms.pos_operation_approval import clean_comment, make_context, authorize
	from rms.rms.doctype.pos_return.pos_return import POSReturn
	comment = clean_comment(comment)
	items = frappe.parse_json(items or "[]")
	payments = frappe.parse_json(payments or "[]")
	if not isinstance(items, list) or not isinstance(payments, list):
		frappe.throw(_("Return items and refund payments must be lists."))
	session = get_user_session()
	if not session or session.status != "Open":
		frappe.throw(_("Open your Cashier Session before requesting a return."))
	from rms.rms.doctype.pos_action_reason.pos_action_reason import validate_pos_action_reason
	reason = validate_pos_action_reason(action_reason, "Return")
	assert_store_access(session.store)
	frappe.db.sql("select name from `tabPOS Invoice` where name = %s for update", source_pos_invoice)
	source = frappe.get_doc("POS Invoice", source_pos_invoice)
	from rms.api.retail_credit import operation_id, fingerprint
	key = operation_id(request_id) if request_id else None
	signature = fingerprint([source.name, items, payments, action_reason, comment, return_outcome, expected_reduction])
	if key:
		prior = frappe.db.get_value("POS Return", {"request_id": key}, ["name", "owner", "store", "request_hash", "status", "return_pos_invoice"], as_dict=True, for_update=True)
		if prior:
			if prior.owner != frappe.session.user or prior.store != session.store or prior.request_hash != signature:
				frappe.throw(_("This return ID belongs to another request."))
			return {"name": prior.name, "status": prior.status, "return_pos_invoice": prior.return_pos_invoice}
	allowed_lines = {row.name: row for row in get_returnable_sale_items(source_pos_invoice, session=session, explain_deadline=True)}
	if not allowed_lines:
		frappe.throw(_("This POS Invoice has no returnable items for this Store."))
	waste_flags = {bool(validate_void_waste_flag(item.get("is_waste", 0))) for item in items}
	if len(waste_flags) > 1:
		frappe.throw(_("Mark the entire return as waste or non-waste."))
	ret = frappe.new_doc("POS Return")
	ret.return_outcome = return_outcome
	ret.request_id = key
	ret.request_hash = signature
	ret.store = session.store
	ret.cashier_session = session.name
	ret.source_pos_invoice = source.name
	ret.action_reason = action_reason
	ret.reason = reason
	ret.comment = comment
	ret.is_waste = int(next(iter(waste_flags), False))
	for item in items:
		line_name = item.get("source_pos_invoice_item")
		if line_name not in allowed_lines:
			frappe.throw(_("Select return items from the source POS Invoice."))
		ret.append("items", {"source_pos_invoice_item": line_name,
			"qty": flt(item.get("qty")), "is_waste": ret.is_waste})
	for payment in payments:
		ret.append("payments", {"mode_of_payment": payment.get("mode_of_payment"), "amount": flt(payment.get("amount"))})
	ret.validate_request()
	if expected_reduction is not None:
		from rms.api.retail_credit import money
		if money(expected_reduction) != money(ret.receivable_reduction):
			frappe.throw(_("The customer's unpaid balance changed. Preview this return again."))
	context = make_context("Return", source.name, session.store, {
		"items": sorted([{"source_pos_invoice_item": row.source_pos_invoice_item, "qty": flt(row.qty), "is_waste": ret.is_waste,
			"title": frappe.get_cached_value("Item", row.item_code, "item_name") or row.item_code,
			"reserved_qty": POSReturn.get_reserved_qty(row.source_pos_invoice_item)} for row in ret.items], key=lambda row: row["source_pos_invoice_item"]),
		"payments": sorted([{"mode_of_payment": row.mode_of_payment, "amount": flt(row.amount)} for row in ret.payments], key=lambda row: row["mode_of_payment"]),
		"action_reason": action_reason, "is_waste": ret.is_waste, "comment": comment,
		**({"return_outcome": return_outcome} if return_outcome != "Refund" else {}),
		**({"receivable_reduction": ret.receivable_reduction} if ret.receivable_reduction else {}),
	}, source.modified, session.name)
	if approval_request_only:
		return {"operation_context": context}
	frappe.db.savepoint("rms_request_pos_return")
	try:
		grant = None
		if retail_approval_request is not None or source.get("rms_retail_session"):
			from rms import retail_approval
			require_pos_action("can_checkout")
			caps = get_pos_capabilities()
			authorization = dict(approved_by=frappe.session.user)
			if retail_approval_request or not caps["can_request_returns"] or (ret.is_waste and not caps["can_return_waste"]):
				payload = dict(context["payload"], amount=ret.refund_total, currency=source.currency,
					customer=source.customer, version=context["version"], request_id=key)
				ctx = retail_approval.context(retail_approval.RETURN, session, source.name, payload)
				result = retail_approval.authorize(ctx, retail_approval_request)
				if not result.get("approval"):
					return result
				grant = retail_approval.require_grant(ctx, result["approval"])
				authorization = dict(approved_by=grant.approver, approval_challenge=grant.name)
		else:
			authorization = authorize(context, approval_approver, approval_password, approval_code)
		if authorization.get("requires_manager_authorization"):
			return {**authorization, "refund_total": ret.refund_total, "currency": source.currency}
		ret.approval_challenge = authorization.get("approval_challenge")
		ret.insert(ignore_permissions=True)
		result = approve_pos_return_document(ret, authorization["approved_by"])
		if grant:
			retail_approval.consume(grant, result["return_pos_invoice"])
		return result
	except Exception:
		frappe.db.rollback(save_point="rms_request_pos_return")
		raise


@frappe.whitelist(methods=["POST"])
def preview_pos_return(source_pos_invoice, items, action_reason=None, return_outcome="Refund", preferred_method=None):
	require_pos_role()
	items = frappe.parse_json(items or "[]")
	if not isinstance(items, list) or not items:
		frappe.throw(_("Select at least one return item."))
	session = get_user_session()
	if not session or session.status != "Open":
		frappe.throw(_("Open your Cashier Session before previewing a return."))
	from rms.rms.doctype.pos_action_reason.pos_action_reason import validate_pos_action_reason
	reason = validate_pos_action_reason(action_reason, "Return")
	assert_store_access(session.store)
	frappe.db.sql("select name from `tabPOS Invoice` where name = %s for update", source_pos_invoice)
	allowed_lines = {row.name for row in get_returnable_sale_items(source_pos_invoice, session=session, explain_deadline=True)}
	ret = frappe.new_doc("POS Return")
	ret.store = session.store
	ret.cashier_session = session.name
	ret.source_pos_invoice = source_pos_invoice
	ret.action_reason = action_reason
	ret.reason = reason
	waste_flags = {bool(validate_void_waste_flag(item.get("is_waste", 0))) for item in items}
	if len(waste_flags) > 1:
		frappe.throw(_("Mark the entire return as waste or non-waste."))
	ret.is_waste = int(next(iter(waste_flags), False))
	seen = set()
	for item in items:
		line_name = item.get("source_pos_invoice_item")
		if line_name not in allowed_lines or line_name in seen:
			frappe.throw(_("Select unique return lines from the source POS Invoice."))
		seen.add(line_name)
		ret.append("items", {"source_pos_invoice_item": line_name, "qty": flt(item.get("qty")),
			"is_waste": ret.is_waste})
	for row in ret.items:
		ret.validate_return_line(row)
	invoice = ret.build_return_invoice()
	from rms.rms.doctype.pos_return.pos_return import get_return_refund_total
	from rms.api.retail_credit import return_split
	total = get_return_refund_total(invoice)
	from rms.api.retail_credit import plan_refund, refundable_tenders
	source = frappe.get_doc("POS Invoice", source_pos_invoice)
	profile = frappe.get_doc("POS Profile", session.pos_profile)
	plan = return_split(source, profile, total, return_outcome)
	plan["payments"] = plan_refund(refundable_tenders(source, profile), plan["refund_payment"], preferred_method) if plan["refund_payment"] else []
	return {"refund_total": total, "currency": invoice.currency, **plan}


@frappe.whitelist(methods=["POST"])
def approve_pos_return(return_name):
	if frappe.session.user == "Guest" or not (set(frappe.get_roles()) & {"POS Manager", "System Manager"}):
		frappe.throw(_("Only a POS Manager can approve a return."), frappe.PermissionError)
	ret = frappe.get_doc("POS Return", return_name, for_update=True)
	permissions = get_pos_capabilities()
	if ret.status != "Approved" and (not permissions.get("can_request_returns") or (ret.is_waste and not permissions.get("can_return_waste"))):
		frappe.throw(_("Your POS User requires manager authorization for this return. Use the POS approval flow."), frappe.PermissionError)
	return approve_pos_return_document(ret, frappe.session.user)


def approve_pos_return_document(ret, manager):
	frappe.db.savepoint("rms_approve_pos_return")
	try:
		return _approve_pos_return_document(ret, manager)
	except Exception:
		frappe.db.rollback(save_point="rms_approve_pos_return")
		raise


def _approve_pos_return_document(ret, manager):
	assert_store_access(ret.store)
	order = get_pos_order_for_invoice(ret.source_pos_invoice, ["restaurant_brand", "order_type"])
	if order:
		require_order_scope(order)
	if ret.status == "Approved" and ret.return_pos_invoice:
		return {"name": ret.name, "status": ret.status, "return_pos_invoice": ret.return_pos_invoice,
			"stock_entry": ret.stock_entry, "waste_stock_entry": ret.waste_stock_entry, "refund_total": ret.refund_total}
	if ret.status != "Pending Approval":
		frappe.throw(_("Only a return Pending Approval can be approved."))
	session = frappe.get_doc("Cashier Session", ret.cashier_session, for_update=True)
	if session.status != "Open":
		frappe.throw(_("The cashier session must remain Open through return approval."))
	frappe.db.sql("select name from `tabPOS Invoice` where name = %s for update", ret.source_pos_invoice)
	ret.validate_request()
	invoice = ret.build_return_invoice()
	profile = frappe.get_doc("POS Profile", session.pos_profile)
	profile_methods = {row.mode_of_payment for row in profile.payments}
	if any(row.mode_of_payment not in profile_methods for row in ret.payments):
		frappe.throw(_("A refund Mode of Payment is no longer enabled on the cashier POS Profile."))
	from rms.treasury import invoice_account

	invoice.set("payments", [])
	for index, payment in enumerate(ret.payments):
		invoice.append("payments", {
			"mode_of_payment": payment.mode_of_payment,
			"amount": -flt(payment.amount),
			"default": 1 if index == 0 else 0,
			"account": invoice_account(payment.mode_of_payment, invoice.company, session.get("treasury")),
			"type": frappe.db.get_value("Mode of Payment", payment.mode_of_payment, "type"),
		})
	if ret.receivable_reduction or ret.customer_credit or invoice.redeem_loyalty_points:
		invoice.flags.rms_account_return = True
		if not invoice.payments:
			# ERPNext requires a tender row even when the credit note moves no money.
			method = next((m.mode_of_payment for m in profile.payments if m.default), None)
			method = method or next((m.mode_of_payment for m in profile.payments), None)
			if not method:
				frappe.throw(_("Configure a payment method on the POS Profile."))
			invoice.append("payments", {"mode_of_payment": method, "amount": 0,
				"account": invoice_account(method, invoice.company, session.get("treasury"))})
	refund_amount = sum(flt(row.amount) for row in ret.payments)
	invoice.paid_amount = -refund_amount
	invoice.base_paid_amount = -refund_amount * flt(invoice.conversion_rate or 1)
	invoice.change_amount = 0
	invoice.base_change_amount = 0
	from rms.rms.doctype.pos_return.pos_return import get_return_refund_total
	if abs(get_return_refund_total(invoice) - flt(ret.refund_total)) > 0.01:
		frappe.throw(_("The ERPNext Credit Note total changed. Refresh the return and submit it again."))
	actor = frappe.session.user
	try:
		frappe.set_user("Administrator")
		with allow_rms_cashier_session_pos_invoice(invoice, session, session.user), prevent_pos_item_price_autoinsert(invoice):
			invoice.flags.ignore_permissions = True
			invoice.insert(ignore_permissions=True)
			invoice.owner = session.user
			frappe.db.set_value("POS Invoice", invoice.name, "owner", session.user, update_modified=False)
			invoice.submit()
		if invoice.currency != frappe.get_cached_value("Company", invoice.company, "default_currency"):
			from rms.api.retail_credit import post_individual_invoice
			post_individual_invoice(invoice)
		company = frappe.db.get_value("Store", ret.store, "company")
		stock_items = ret.build_stock_receipt_items(include_waste=True) if ret.is_waste else ret.build_stock_receipt_items()
		from rms.stock import create_material_receipt

		stock_entry = create_material_receipt(company, stock_items,
			_("POS return {0}: items received{1}").format(ret.name, _(" for waste disposal") if ret.is_waste else ""))
		waste_stock_entry = None
		if ret.is_waste and stock_items:
			waste_stock_entry = create_material_issue(company, stock_items,
				stock_items[0].get("expense_account"), _("Waste from POS return {0}: {1}").format(ret.name, ret.reason), stock_entry_type="Void")
	finally:
		frappe.set_user(actor)
	ret.return_pos_invoice = invoice.name
	ret.stock_entry = stock_entry
	ret.waste_stock_entry = waste_stock_entry
	ret.status = "Approved"
	ret.approved_by = manager
	ret.approved_at = now_datetime()
	ret.flags.allow_workflow_update = True
	ret.save(ignore_permissions=True)
	if ret.receivable_reduction or ret.customer_credit:
		from rms.api.retail_credit import post_return_balance
		try:
			frappe.set_user("Administrator")
			post_return_balance(ret, invoice)
		finally:
			frappe.set_user(actor)
	from rms.api.thermal_print import after_payment
	print_job = after_payment(invoice, session)
	from rms.api.thermal_print import settings
	from rms.local_print import invoice_slip
	config = settings(invoice.pos_profile)
	local_receipt = invoice_slip(invoice, session) if config and config.local_usb else None
	return {"print_job": print_job, "local_receipt": local_receipt,
		"auto_local_receipt": bool(config and config.local_usb and config.rms_auto_receipt), "name": ret.name, "status": ret.status, "return_pos_invoice": invoice.name,
		"stock_entry": stock_entry, "waste_stock_entry": waste_stock_entry, "refund_total": ret.refund_total}


@frappe.whitelist(methods=["POST"])
def reject_pos_return(return_name, reason=None):
	if frappe.session.user == "Guest" or not (set(frappe.get_roles()) & {"POS Manager", "System Manager"}):
		frappe.throw(_("Only a POS Manager can reject a return."), frappe.PermissionError)
	ret = frappe.get_doc("POS Return", return_name)
	assert_store_access(ret.store)
	order = get_pos_order_for_invoice(ret.source_pos_invoice, ["restaurant_brand", "order_type"])
	if order:
		require_order_scope(order)
	if ret.status != "Pending Approval":
		frappe.throw(_("Only a return Pending Approval can be rejected."))
	ret.status = "Rejected"
	ret.rejected_by = frappe.session.user
	ret.rejected_at = now_datetime()
	if reason:
		ret.reason = reason
	ret.flags.allow_workflow_update = True
	ret.save(ignore_permissions=True)
	return {"name": ret.name, "status": ret.status}


# Public operation approval endpoints live with their authorization implementation.
from rms.pos_operation_approval import request_pos_operation_approval, issue_pos_operation_approval_code, get_pending_pos_operation_approvals  # noqa: F401
