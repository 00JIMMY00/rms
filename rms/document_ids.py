"""Readable IDs for the documents a branch Slave creates and sends to its Master.

`MAADI-INV-24122026-0001` reads as Store abbreviation, document type, creation date
and that day's number. Only the Slave uses this form, so its IDs cannot collide with
the ones the Master creates for the same Store.
"""
import frappe
from frappe.utils import getdate, nowdate

from rms.order_naming import next_sequence
from rms.streaming_policy import ERP_TRANSACTIONS, RMS_OPERATIONS, resolve_branch

TYPE_CODES = {
	"POS Opening Entry": "OPEN",
	"POS Invoice": "INV",
	"POS Closing Entry": "CLOSE",
	"Sales Invoice": "SINV",
	"Stock Entry": "STE",
	"Journal Entry": "JV",
	"Cashier Session": "SES",
	"POS Order": "ORD",
	"Kitchen Ticket": "KT",
	"POS Return": "RET",
	"Shift Expense": "EXP",
	"Waste Entry": "WST",
	"Table Reservation": "RES",
	"Reservation Payment": "RPAY",
}


def _store(doc):
	if doc.doctype in RMS_OPERATIONS:
		return doc.get("store")
	if doc.doctype not in ERP_TRANSACTIONS:
		return None
	# A new document has no name yet, or a temporary one from its native series.
	branches = resolve_branch(frappe._dict(
		doctype=doc.doctype, pos_profile=doc.get("pos_profile"), company=doc.get("company"),
	), None)
	if len(branches) != 1:
		return None
	return frappe.db.get_value("Store", {"streaming_branch": next(iter(branches))})


def id_prefix(doc):
	"""Return this document's readable prefix, or None to keep its usual naming."""
	if doc.doctype not in TYPE_CODES or frappe.conf.get("arab_streaming_site_role") != "Slave":
		return None
	from arab_streaming.streaming.context import replay_source

	if replay_source() or frappe.flags.in_import:
		return None
	store = _store(doc)
	# A Store that has not received its abbreviation yet must keep selling.
	abbreviation = store and frappe.db.get_value("Store", store, "abbreviation")
	if not abbreviation:
		return None
	return f"{abbreviation}-{TYPE_CODES[doc.doctype]}-{getdate(nowdate()).strftime('%d%m%Y')}-"


def autoname(doc, method=None):
	"""Run after Arab Streaming's partitioned naming and replace its Branch hash."""
	prefix = id_prefix(doc)
	if not prefix:
		return
	doc.name = prefix + next_sequence(prefix)
	if doc.doctype == "POS Order":
		doc.naming_series = prefix
