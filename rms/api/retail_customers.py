"""Customer maintenance and read-only account information for the retail register."""

import hashlib
import json

import frappe
from frappe import _
from frappe.utils import validate_email_address

from rms.api import pos


def _editor_details(doc, store):
	details = pos.get_customer_details(doc.name, store)
	contact_email = (
		frappe.db.get_value("Contact", doc.customer_primary_contact, "email_id")
		if doc.customer_primary_contact
		else doc.email_id
	)
	details["email"] = contact_email or ""
	# Linked contacts and addresses can be edited in Desk without touching Customer.modified.
	snapshot = json.dumps([str(doc.modified), details], sort_keys=True)
	details["revision"] = hashlib.sha256(snapshot.encode()).hexdigest()
	return details


@frappe.whitelist()
def editor(store: str, customer: str | None = None):
	pos.require_pos_role()
	pos.assert_store_access(store)
	doc = frappe.get_doc("Customer", customer) if customer else None
	details = _editor_details(doc, store) if doc else None
	can_edit_master = frappe.has_permission(
		"Customer", "write" if doc else "create", doc=doc
	)
	if doc and (can_edit_master or doc.has_permission("read")):
		details.update(customer_group=doc.customer_group, tax_id=doc.tax_id)
	groups = []
	if can_edit_master and frappe.has_permission("Customer Group", "read"):
		groups = frappe.get_list(
			"Customer Group",
			filters={"is_group": 0},
			pluck="name",
			order_by="name",
			limit_page_length=0,
		)
	return {
		"customer": details,
		"groups": groups,
		"can_edit_master": bool(can_edit_master),
	}


@frappe.whitelist(methods=["POST"])
def save(
	store: str,
	customer_name: str,
	phones,
	addresses=None,
	customer: str | None = None,
	revision: str | None = None,
	email=None,
	customer_group=None,
	tax_id=None,
):
	pos.require_pos_role()
	pos.assert_store_access(store)
	if customer:
		current = frappe.get_doc("Customer", customer, for_update=True)
		if _editor_details(current, store)["revision"] != revision:
			frappe.throw(
				_("Customer details changed. Reopen the customer before saving.")
			)
	if customer_group is not None or tax_id is not None:
		frappe.has_permission(
			"Customer", "write" if customer else "create", doc=customer, throw=True
		)
	if customer_group is not None and (
		not isinstance(customer_group, str)
		or not frappe.get_list(
			"Customer Group",
			filters={"name": customer_group, "is_group": 0},
			pluck="name",
			limit_page_length=1,
		)
	):
		frappe.throw(_("Choose an available customer group."))
	if tax_id is not None and (not isinstance(tax_id, str) or len(tax_id) > 140):
		frappe.throw(_("Enter a tax ID of up to 140 characters."))
	if email is not None and (
		not isinstance(email, str)
		or len(email) > 140
		or (email and ("," in email or validate_email_address(email) != email))
	):
		frappe.throw(_("Enter one valid email address."))

	if not customer:
		rows = pos._parse_customer_addresses(
			phones, error_message="Invalid phone numbers."
		)
		primary = next(
			(
				r.get("phone")
				for r in rows
				if isinstance(r, dict) and r.get("is_default")
			),
			None,
		)
		if (
			isinstance(primary, str)
			and isinstance(customer_name, str)
			and frappe.db.get_value(
				"Customer",
				{
					"customer_name": customer_name.strip(),
					"mobile_no": primary.strip(),
					"disabled": 0,
				},
				"name",
				for_update=True,
			)
		):
			frappe.throw(
				_(
					"A customer with this name and phone already exists. Select them from search."
				)
			)

	result = pos.save_customer_details(
		customer_name, store, phones, addresses, customer
	)
	doc = frappe.get_doc("Customer", result["name"])
	previous_email = doc.email_id
	if email is not None:
		doc.email_id = _set_contact_email(doc, email)
	elif customer:
		# Changing the default phone can also change the primary Contact.
		doc.email_id = frappe.db.get_value(
			"Contact", doc.customer_primary_contact, "email_id"
		)
	if customer_group is not None:
		doc.customer_group = customer_group
	if tax_id is not None:
		doc.tax_id = tax_id.strip()
	if (
		customer_group is not None
		or tax_id is not None
		or doc.email_id != previous_email
	):
		doc.save(ignore_permissions=True)
	return result


def _set_contact_email(customer, email):
	contact = frappe.get_doc("Contact", customer.customer_primary_contact)
	if (contact.email_id or "") == email:
		return contact.email_id
	if (
		contact.user
		or (email and frappe.db.exists("User", {"email": email}))
		or not pos._exclusive_customer_link(contact, customer.name)
	):
		frappe.throw(
			_(
				"Edit the email for a shared or user-linked Contact from the Contact form."
			)
		)

	if email:
		primary = next(
			(row for row in contact.email_ids if row.email_id == email), None
		)
		if not primary:
			primary = contact.append("email_ids", {"email_id": email})
		for row in contact.email_ids:
			row.is_primary = int(row is primary)
	else:
		if len(contact.email_ids) > 1:
			frappe.throw(
				_(
					"Choose another primary email or manage the addresses in the Contact form."
				)
			)
		contact.set("email_ids", [])

	contact.save(ignore_permissions=True)
	return contact.email_id


def _visible_amounts(doctype, filters, amount, currency):
	"""Aggregate permitted documents independently for each account currency."""
	if not frappe.has_permission(doctype, "read"):
		return None
	return frappe.get_list(
		doctype,
		filters={**filters, "docstatus": 1},
		fields=[f"{currency} as currency", f"sum({amount}) as amount"],
		group_by=currency,
		order_by=currency,
		limit_page_length=0,
	)


@frappe.whitelist()
def account(store: str, customer: str):
	from erpnext.accounts.doctype.loyalty_program.loyalty_program import (
		get_loyalty_details,
	)

	pos.require_pos_action("can_view_sales_history")
	company = pos.assert_store_access(store).company
	doc = pos._get_pos_customer(customer)
	doc.check_permission("read")
	invoices = {"company": company, "customer": doc.name}
	receivable = _visible_amounts(
		"Sales Invoice",
		{**invoices, "outstanding_amount": [">", 0]},
		"outstanding_amount",
		"party_account_currency",
	)
	credits = _visible_amounts(
		"Sales Invoice",
		{**invoices, "outstanding_amount": ["<", 0]},
		"outstanding_amount",
		"party_account_currency",
	)
	for row in credits or []:
		row.amount = abs(row.amount)
	advances = _visible_amounts(
		"Payment Entry",
		{
			"company": company,
			"party_type": "Customer",
			"party": doc.name,
			"payment_type": "Receive",
			"unallocated_amount": [">", 0],
		},
		"unallocated_amount",
		"paid_from_account_currency",
	)
	points = None
	if doc.loyalty_program:
		points = get_loyalty_details(doc.name, doc.loyalty_program, company=company)[
			"loyalty_points"
		]
	return {
		"company": company,
		"receivable": receivable,
		"credits": credits,
		"advances": advances,
		"loyalty_program": doc.loyalty_program,
		"points": points,
		"customer_price_list": doc.default_price_list
		or frappe.db.get_value(
			"Customer Group", doc.customer_group, "default_price_list"
		),
	}
