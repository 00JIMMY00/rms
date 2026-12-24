"""Stock cost belongs to the Master; a Slave records quantities only.

A Slave never receives Item costs, so ERPNext cannot post a cost of goods sold
there. The Master values every replicated document from its own ledger, and keeps
the payable that the branch actually collected.
"""

import frappe
from frappe import _
from frappe.utils import cint, flt

# Never accept these from a Slave: ERPNext would trust a positive receipt rate,
# and a zero-rate permission would post no cost at all.
SOURCE_COSTS = {
	"Sales Invoice": ("incoming_rate", "allow_zero_valuation_rate"),
	"Stock Entry": ("basic_rate", "valuation_rate", "allow_zero_valuation_rate", "set_basic_rate_manually"),
}
# Values the Master derived itself. Later events still carry the Slave's own.
DERIVED_ROW_VALUES = {
	"Sales Invoice": SOURCE_COSTS["Sales Invoice"],
	"Stock Entry": (*SOURCE_COSTS["Stock Entry"], "basic_amount", "amount"),
}
DERIVED_VALUES = {
	"Sales Invoice": (),
	"Stock Entry": ("total_incoming_value", "total_outgoing_value", "value_difference", "total_amount"),
}
CONSOLIDATED_TOTALS = (
	"is_consolidated",
	"rounded_total",
	"base_rounded_total",
	"rounding_adjustment",
	"base_rounding_adjustment",
	"change_amount",
	"base_change_amount",
)


def is_slave():
	return frappe.conf.get("arab_streaming_site_role") == "Slave"


def receiving_from_slave():
	from arab_streaming.streaming.context import replay_source

	return bool(frappe.conf.get("arab_streaming_site_role") == "Master" and replay_source())


def record_quantities_only(company, method=None):
	"""Company before_validate: covers setup, streamed updates and manual edits."""
	if is_slave():
		company.enable_perpetual_inventory = 0


def ensure_quantities_only():
	"""Apply the rule to Slaves that already hold a Company.

	ERPNext refuses this change once stock has moved, to protect the stock value in
	the ledger. A Slave's stock value has no meaning, so write the setting directly.
	"""
	if not is_slave():
		return
	for name in frappe.get_all("Company", filters={"enable_perpetual_inventory": 1}, pluck="name"):
		frappe.db.set_value("Company", name, "enable_perpetual_inventory", 0, update_modified=False)
	for name in frappe.get_all("Company", pluck="name"):
		accept_setting_in_checkpoint(name)


def accept_setting_in_checkpoint(name):
	"""Do not let our own change look like a local edit to the next Company event.

	Only a checkpoint that matches the Company in everything else is refreshed, so a
	real local edit still stops the event for review.
	"""
	from arab_streaming.protocol.codec import digest, snapshot, value_digest
	from arab_streaming.streaming.guards import system_write

	current = snapshot(frappe.get_doc("Company", name))
	if "enable_perpetual_inventory" not in current:
		return
	before = digest(dict(current, enable_perpetual_inventory=1))
	with system_write():
		for state in frappe.get_all(
			"Streaming Record State",
			filters={"reference_doctype": "Company", "local_name": name, "local_digest": before},
			pluck="name",
		):
			checkpoint = frappe.get_doc("Streaming Record State", state)
			checkpoint.local_digest = digest(current)
			checkpoint.local_value_digest = value_digest(current)
			checkpoint.save(ignore_permissions=True)


def value_on_master(doc, method=None):
	"""before_validate: drop the Slave's costs so ERPNext looks up the Master's."""
	if not receiving_from_slave():
		return
	for row in doc.get("items") or []:
		for field in SOURCE_COSTS[doc.doctype]:
			row.set(field, 0)


def keep_consolidated_payable(invoice, method=None):
	"""before_validate: a merged invoice owes the sum of its receipts.

	Every POS receipt is rounded on its own. ERPNext keeps that sum only while the
	merge sets these flags, which do not travel. Without them the Master rounds the
	total once and books the difference as change paid from the drawer.
	"""
	if not (receiving_from_slave() and cint(invoice.is_consolidated)):
		return
	names = {row.pos_invoice for row in invoice.items}
	receipts = (
		frappe.get_all(
			"POS Invoice",
			filters={"name": ["in", list(names)], "docstatus": 1, "company": invoice.company},
			fields=["rounding_adjustment", "change_amount"],
		)
		if all(names)
		else []
	)
	if not names or len(receipts) != len(names):
		frappe.throw(_("The consolidated Sales Invoice refers to POS Invoices that are not on this site."))
	adjustment = sum(flt(row.rounding_adjustment) for row in receipts)
	# ERPNext rounds the total itself when the receipts carry no adjustment.
	if abs(adjustment) >= 0.005 and abs(adjustment - flt(invoice.rounding_adjustment)) >= 0.005:
		frappe.throw(_("The consolidated Sales Invoice rounding does not match its POS Invoices."))
	change = sum(flt(row.change_amount) for row in receipts)
	if flt(invoice.change_amount) and abs(change - flt(invoice.change_amount)) >= 0.005:
		frappe.throw(_("The consolidated Sales Invoice change does not match its POS Invoices."))
	invoice.flags.is_consolidated = True
	invoice.flags.keep_change_amount = True


def keep_master_values(doc, method=None):
	"""before_update_after_submit: a later event must not replace the Master's costs."""
	previous = doc.get_doc_before_save()
	if not (receiving_from_slave() and previous):
		return
	fields = DERIVED_VALUES[doc.doctype]
	if doc.doctype == "Sales Invoice" and not cint(previous.is_consolidated):
		# Received before the Master kept the merge marker; its posted totals stand.
		fields = CONSOLIDATED_TOTALS
	for field in fields:
		doc.set(field, previous.get(field))
	rows = {row.name: row for row in previous.get("items") or []}
	for row in doc.get("items") or []:
		if row.name in rows:
			for field in DERIVED_ROW_VALUES[doc.doctype]:
				row.set(field, rows[row.name].get(field))
	if doc.doctype == "Sales Invoice":
		keep_blank_tax_currency(doc, previous)


def keep_blank_tax_currency(invoice, previous):
	"""Insertion leaves this display value empty here although the Slave stored it."""
	taxes = {row.name: row for row in previous.get("taxes") or []}
	for row in invoice.get("taxes") or []:
		before = taxes.get(row.name)
		if before and not before.account_currency and before.account_head == row.account_head:
			row.account_currency = before.account_currency
