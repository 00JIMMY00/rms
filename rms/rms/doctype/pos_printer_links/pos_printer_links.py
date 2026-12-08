import re

import frappe
from frappe import _
from frappe.model.document import Document

RESERVED = {"invoices", "payments", "purchasing", "settings"}


def network_printer(name):
	row = frappe.db.get_value("Network Printer Settings", name, ["rms_delivery_channel"], as_dict=True)
	return row and row.rms_delivery_channel in (None, "", "Server CUPS")


class POSPrinterLinks(Document):
	def validate(self):
		seen = set()
		for row in self.links:
			register = (row.register_id or "").strip().removeprefix("/retail-pos/").strip("/")
			if register in RESERVED or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", register):
				frappe.throw(_("Row {0}: choose a register ID using lowercase letters, digits, hyphens or underscores. Existing POS page names are reserved.").format(row.idx))
			if register in seen:
				frappe.throw(_("Row {0}: this register ID already has a printer.").format(row.idx))
			if not network_printer(row.printer):
				frappe.throw(_("Row {0}: select a Server CUPS printer.").format(row.idx))
			row.register_id = register
			seen.add(register)


def linked_printer(register):
	if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", register) or register in RESERVED:
		frappe.throw(_("Invalid POS printer link."))
	printer = frappe.db.get_value("POS Printer Link", {
		"parent": "POS Printer Links", "parenttype": "POS Printer Links", "parentfield": "links",
		"register_id": register,
	}, "printer")
	if not printer or not network_printer(printer):
		frappe.throw(_("This register link has no active network printer. Check POS Printer Links."))
	return printer


def current_printer():
	request = getattr(frappe.local, "request", None)
	register = request.headers.get("X-RMS-Register-ID") if request else None
	return linked_printer(register) if register else None
