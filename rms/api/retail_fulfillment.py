"""Review a retail document draft before its stock or accounting posting."""

from decimal import Decimal, InvalidOperation

import frappe
from frappe import _
from frappe.contacts.doctype.address.address import get_address_display, get_address_display_list

from rms.api import pos
from rms.api.retail_register import current_session


KINDS = ("Quotation", "Sales Order", "Delivery Note", "Purchase Order", "Purchase Receipt")


def draft(store, kind, name, lock=False):
	pos.require_pos_action("can_use_retail_documents")
	session = current_session(store)
	if kind not in KINDS:
		frappe.throw(_("Choose a fulfillment document."))
	if lock and frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("The cashier session has closed."))
	doc = frappe.get_doc(kind, name, for_update=lock)
	doc.check_permission("write")
	if doc.rms_document_store != store or doc.company != frappe.get_cached_value("Store", store, "company"):
		frappe.throw(_("Document outside the selected store."), frappe.PermissionError)
	if doc.docstatus != 0:
		frappe.throw(_("Only a draft can be edited."))
	return doc


def addresses(doc):
	if not doc.meta.has_field("shipping_address_name"):
		return []
	customer = doc.party_name if doc.doctype == "Quotation" else doc.customer
	return [
		dict(name=r.name, title=", ".join(filter(None, [r.address_title, r.address_line1, r.city])))
		for r in get_address_display_list("Customer", customer)
		if not r.disabled
	]


def rule_rows(doc, rule):
	return [
		r
		for r in doc.taxes
		if r.charge_type == "Actual"
		and r.account_head == rule.account
		and (not rule.cost_center or r.cost_center == rule.cost_center)
	]


@frappe.whitelist()
def review(store, kind, name):
	doc = draft(store, kind, name)
	selling = doc.meta.has_field("shipping_address_name")
	rules = (
		frappe.get_list(
			"Shipping Rule",
			filters={
				"company": doc.company,
				"disabled": 0,
				"shipping_rule_type": "Selling" if selling else "Buying",
			},
			fields=["name", "label"],
			limit_page_length=0,
		)
		if frappe.has_permission("Shipping Rule", "read")
		else []
	)
	return dict(
		modified=str(doc.modified),
		items=[dict(id=r.name, title=r.item_name or r.item_code, qty=r.qty, uom=r.uom) for r in doc.items],
		selling=selling,
		addresses=addresses(doc),
		address=doc.get("shipping_address_name"),
		rules=rules,
		rule=doc.shipping_rule,
		total=doc.grand_total,
		currency=doc.currency,
	)


@frappe.whitelist(methods=["POST"])
def save(store, kind, name, modified, quantities: dict, address=None, rule=None):
	doc = draft(store, kind, name, lock=True)
	if modified != str(doc.modified):
		frappe.throw(_("This draft changed. Reopen it to review the latest quantities."))
	if set(quantities) != {r.name for r in doc.items}:
		frappe.throw(_("The document lines changed. Reopen this draft."))
	for row in list(doc.items):
		try:
			qty = Decimal(str(quantities[row.name]))
		except (TypeError, ValueError, InvalidOperation):
			qty = Decimal("NaN")
		if (
			not qty.is_finite()
			or not 0 <= qty <= Decimal("1000000000")
			or qty != qty.quantize(Decimal(".000001"))
		):
			frappe.throw(_("Enter valid non-negative quantities with up to six decimals."))
		if not qty:
			doc.remove(row)
		else:
			row.qty = float(qty)
	if not doc.items:
		frappe.throw(_("Keep at least one item in the draft."))
	if doc.meta.has_field("shipping_address_name") and (address or "") != (doc.shipping_address_name or ""):
		if address and address not in {r["name"] for r in addresses(doc)}:
			frappe.throw(_("Select a shipping address linked to this customer."))
		doc.shipping_address_name = address or None
		doc.shipping_address = get_address_display(address) if address else ""
	if (rule or "") != (doc.shipping_rule or ""):
		if doc.shipping_rule:
			old = frappe.get_doc("Shipping Rule", doc.shipping_rule)
			rows = rule_rows(doc, old)
			if len(rows) != 1 or rows[0].description != old.label:
				frappe.throw(_("Review the existing shipping tax row in ERPNext before changing this rule."))
			doc.remove(rows[0])
		if rule:
			new = frappe.get_doc("Shipping Rule", rule)
			new.check_permission("read")
			side = "Selling" if doc.meta.has_field("shipping_address_name") else "Buying"
			if (
				new.disabled
				or new.company != doc.company
				or new.shipping_rule_type != side
				or rule_rows(doc, new)
			):
				frappe.throw(_("Choose an enabled shipping rule with a separate shipping charge account."))
		doc.shipping_rule = rule or None
	doc.save()
	return dict(modified=str(doc.modified), total=doc.grand_total, currency=doc.currency)
