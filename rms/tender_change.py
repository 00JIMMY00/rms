"""Correct the mode of payment of a submitted register sale before it is posted.

A POS Invoice has no ledger entries until its shift closes, so only its tender
rows need to change. ERPNext does not allow edits to them after submission: the
narrow set of tender columns is written here, after it has been checked, both on
the site that took the sale and on the Master that receives it.
"""

import frappe
from frappe import _
from frappe.utils import flt

ROW_FIELDS = ("mode_of_payment", "type", "account", "amount", "base_amount")
INVOICE_FIELDS = ("paid_amount", "base_paid_amount", "change_amount", "base_change_amount")


def replicated():
	from arab_streaming.streaming.context import replay_source

	return bool(frappe.conf.get("arab_streaming_site_role") == "Master" and replay_source())


def require(condition):
	if not condition:
		frappe.throw(_("Only the mode of payment of an open-shift sale can be changed."))


def net_tender(invoice):
	return flt(sum(flt(row.base_amount) for row in invoice.payments) - flt(invoice.base_change_amount), 2)


def write(invoice, method=None):
	"""`before_update_after_submit` hook of POS Invoice."""
	if not (invoice.flags.rms_tender_change or replicated()):
		return
	before = invoice.get_doc_before_save()
	old = {row.name: row for row in before.payments}
	# Added or removed rows are left for Frappe to refuse.
	if set(old) != {row.name for row in invoice.payments}:
		return
	if all(row.mode_of_payment == old[row.name].mode_of_payment for row in invoice.payments):
		return
	require(invoice.docstatus == 1 and not before.is_return and not before.consolidated_invoice)
	require(abs(net_tender(invoice) - net_tender(before)) < 0.01)
	for row in invoice.payments:
		frappe.db.set_value(
			"Sales Invoice Payment", row.name, {field: row.get(field) for field in ROW_FIELDS}, update_modified=False
		)
	frappe.db.set_value(
		"POS Invoice", invoice.name, {field: flt(invoice.get(field)) for field in INVOICE_FIELDS}, update_modified=False
	)


def apply(invoice, methods):
	"""Set the new mode of each tender row. `methods` maps row name to Mode of Payment."""
	from rms import treasury

	converted = []
	for row in invoice.payments:
		method = methods.get(row.name)
		if not method or method == row.mode_of_payment:
			continue
		if treasury.is_cash(row.mode_of_payment) and not treasury.is_cash(method):
			converted.append(row)
		row.mode_of_payment = method
		row.type = frappe.get_cached_value("Mode of Payment", method, "type")
		row.account = treasury.invoice_account(method, invoice.company, invoice.get("rms_treasury"))

	# Only cash gives change. A sale moved off cash keeps what the customer actually paid.
	change = flt(invoice.change_amount)
	cash = sum(flt(row.amount) for row in invoice.payments if treasury.is_cash(row.mode_of_payment))
	if change and cash < change:
		left = change
		for row in converted:
			taken = min(left, flt(row.amount))
			row.amount = flt(row.amount - taken, 2)
			row.base_amount = flt(row.amount * flt(invoice.conversion_rate or 1), 2)
			left -= taken
		require(left < 0.01)
		invoice.paid_amount = flt(invoice.paid_amount - change, 2)
		invoice.base_paid_amount = flt(invoice.base_paid_amount - invoice.base_change_amount, 2)
		invoice.change_amount = invoice.base_change_amount = 0
