"""Cashier devices: the link opened on a computer selects its drawer and receipt printer."""

import re

import frappe
from frappe import _

HEADER = "X-RMS-Register-ID"
PATTERN = r"[a-z0-9][a-z0-9_-]{0,63}"
RESERVED = {"invoices", "payments", "purchasing", "settings"}


def network_printer(name):
	row = frappe.db.get_value("Network Printer Settings", name, ["rms_delivery_channel"], as_dict=True)
	return row and row.rms_delivery_channel in (None, "", "Server CUPS")


def clean_id(value):
	return (value or "").strip().removeprefix("/retail-pos/").strip("/")


def valid_id(value):
	return bool(re.fullmatch(PATTERN, value or "")) and value not in RESERVED


def next_id(store_code, used):
	"""Generate 01-1, 01-2 and so on from the store code."""
	prefix = re.sub(r"[^a-z0-9]+", "-", (store_code or "").lower()).strip("-")[:50] or "pos"
	number = 1
	while f"{prefix}-{number}" in used:
		number += 1
	return f"{prefix}-{number}"


def get_device(register_id):
	"""Return the active device behind a link, or stop with a message the cashier can act on."""
	if not valid_id(register_id):
		frappe.throw(_("Invalid cashier device link."))
	device = frappe.db.get_value(
		"Store POS Device",
		{"parenttype": "Store", "parentfield": "pos_devices", "register_id": register_id, "enabled": 1},
		["register_id", "device_name", "treasury", "printer", "parent as store"],
		as_dict=True,
	)
	if not device:
		frappe.throw(_("This cashier link is not active. Check POS Configuration on the Store."))
	if device.printer and not network_printer(device.printer):
		frappe.throw(_("The printer of this cashier device is no longer available. Check POS Configuration on the Store."))
	return device


def request_id():
	request = getattr(frappe.local, "request", None)
	return request.headers.get(HEADER) if request else None


def current_device():
	register = request_id()
	return get_device(register) if register else None


def current_printer():
	device = current_device()
	return device.printer if device else None


def uses_drawers(store):
	return bool(frappe.db.exists("Store POS Device",
		{"parent": store, "parenttype": "Store", "enabled": 1, "treasury": ["is", "set"]}))


def stores_requiring_link(pos_user):
	"""Stores whose device links replace the shared POS address for this cashier.

	The shared address stays open while any of the cashier's local stores has no drawers,
	and on a Master, which does not operate its branches' tills but is used for purchasing.
	"""
	from rms.streaming_policy import is_store_operated_locally

	assigned = frappe.get_all("POS User Store", filters={"parent": pos_user, "parenttype": "POS User"}, pluck="store")
	stores = [
		store
		for store in (frappe.get_all("Store", filters={"name": ["in", assigned], "enabled": 1}, pluck="name") if assigned else [])
		if is_store_operated_locally(store)
	]
	return stores if stores and all(uses_drawers(store) for store in stores) else []


def opening_device(store):
	"""A store with drawers opens shifts only from a device link. Links without a drawer keep working as before."""
	device = current_device()
	if not device:
		if uses_drawers(store):
			frappe.throw(_("Open the shift from this computer's cashier link. The links are listed under POS Configuration on the Store."))
		return None
	if device.store != store:
		frappe.throw(_("This cashier link belongs to another Store."))
	if not device.treasury and uses_drawers(store):
		frappe.throw(_("Choose a treasury for device {0} under POS Configuration on the Store.").format(device.device_name))
	return device


def assert_device(session):
	"""Money taken on one computer must not be recorded against another computer's drawer."""
	treasury = getattr(session, "treasury", None)
	if (
		not treasury
		or not getattr(frappe.local, "request", None)
		or frappe.flags.rms_checkout_request
		or session.user != frappe.session.user  # A manager approving a refund is not at the drawer.
	):
		return
	device = current_device()
	if device and device.treasury == treasury:
		return
	home = frappe.db.get_value("Store POS Device", {"treasury": treasury, "enabled": 1}, "device_name")
	frappe.throw(
		_("Your shift is open on {0}. Continue there, or close it before using this device.").format(
			home or frappe.db.get_value("Treasury", treasury, "title")
		)
	)
