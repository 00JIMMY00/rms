"""Linked ERPNext documents initiated from the retail register."""

import hashlib
import json
from uuid import UUID

import frappe
from frappe import _
from frappe.utils import cstr, flt, getdate, nowdate

from rms.api import pos
from rms.api.retail_register import current_session
from rms.reservation_payments import DEPOSIT_METHOD

SALES = ("Quotation", "Sales Order", "Delivery Note", "Sales Invoice")
PURCHASE = ("Purchase Order", "Purchase Receipt", "Purchase Invoice")
ROOT = ("Quotation", "Sales Order", "Purchase Order")
TYPES = (*SALES, *PURCHASE, "Payment Entry")
TRANSITIONS = {
	"Quotation": {"Sales Order": "make_sales_order", "Sales Invoice": "make_sales_invoice"},
	"Sales Order": {
		"Delivery Note": "make_delivery_note",
		"Sales Invoice": "make_sales_invoice",
		"Payment Entry": None,
	},
	"Delivery Note": {"Sales Invoice": "make_sales_invoice"},
	"Sales Invoice": {"Payment Entry": None},
	"Purchase Order": {
		"Purchase Receipt": "make_purchase_receipt",
		"Purchase Invoice": "make_purchase_invoice",
	},
	"Purchase Receipt": {"Purchase Invoice": "make_purchase_invoice"},
	"Purchase Invoice": {"Payment Entry": None},
}
MODULES = {
	"Quotation": "selling",
	"Sales Order": "selling",
	"Delivery Note": "stock",
	"Purchase Order": "buying",
	"Purchase Receipt": "stock",
}


def install():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	def field(name, label, kind="Data", options=None, **kw):
		return dict(fieldname=name, label=label, fieldtype=kind, options=options, no_copy=1, **kw)

	fields = {
		dt: [
			field("rms_document_store", "Retail Store", "Link", "Store", read_only=1, search_index=1),
			field("rms_source_type", "Retail Source Type", "Link", "DocType", read_only=1, hidden=1),
			field(
				"rms_source_name", "Retail Source Document", "Dynamic Link", "rms_source_type", read_only=1
			),
			field("rms_request_fingerprint", "Retail Document Fingerprint", read_only=1, hidden=1),
			field("rms_document_key", "Retail Document Request", read_only=1, hidden=1, unique=1),
		]
		for dt in TYPES
	}
	fields["Payment Entry"].append(
		field("rms_document_session", "Retail Payment Session", "Link", "Cashier Session", read_only=1)
	)
	fields["Sales Invoice Item"] = [
		field("rms_quotation_item", "Quotation Line Reference", read_only=1, search_index=1)
	]
	fields["Store"] = [
		field(
			"rms_invoice_detail_labels",
			"Additional retail invoice fields",
			"Small Text",
			description="One optional text field label per line, up to eight labels.",
		)
	]
	fields["POS Invoice"] = [
		field("rms_authorization_reference", "Authorization Reference", read_only=1),
		field("rms_transaction_metadata", "Additional Transaction Details", "Code", "JSON", read_only=1),
	]
	create_custom_fields(fields, update=True)


def store_context(store):
	pos.require_pos_role()
	pos.assert_store_access(store)
	return frappe.get_cached_doc("Store", store)


def extra_labels(store):
	return list(
		dict.fromkeys(
			s.strip()[:64] for s in (store.rms_invoice_detail_labels or "").splitlines() if s.strip()
		)
	)[:8]


@frappe.whitelist()
def metadata_options(store):
	return extra_labels(store_context(store))


def posting_date(details, session):
	details = details or {}
	if not isinstance(details, dict):
		frappe.throw(_("Invalid invoice details."))
	date = getdate(details.get("posting_date") or nowdate())
	if date > getdate(nowdate()) or date < getdate(session.get("opened_at") or session.creation):
		frappe.throw(_("Choose a posting date within the current shift."))
	return date


def apply_invoice_details(invoice, details, session):
	details = details or {}
	invoice.posting_date = posting_date(details, session)
	invoice.set_posting_time = 1
	invoice.po_no = cstr(details.get("po_no")).strip()[:140]
	invoice.po_date = getdate(details["po_date"]) if details.get("po_date") else None
	invoice.rms_authorization_reference = cstr(details.get("reference")).strip()[:140]
	invoice.set("sales_team", [])
	if salesperson := details.get("salesperson"):
		person = frappe.get_doc("Sales Person", salesperson)
		person.check_permission("read")
		if person.is_group or not person.enabled:
			frappe.throw(_("Select an active salesperson."))
		invoice.append("sales_team", dict(sales_person=person.name, allocated_percentage=100))
	extra = details.get("extra") or {}
	if not isinstance(extra, dict) or set(extra) - set(
		extra_labels(frappe.get_cached_doc("Store", session.store))
	):
		frappe.throw(_("Review the configured additional invoice fields."))
	invoice.rms_transaction_metadata = frappe.as_json({k: cstr(v)[:250] for k, v in extra.items() if v})


@frappe.whitelist()
def workspace(store, kind=None, search=""):
	pos.require_pos_action("can_use_retail_documents")
	context = store_context(store)
	types = [dt for dt in TYPES if frappe.has_permission(dt, "read")]
	kind = kind or next(iter(types), None)
	if kind and kind not in types:
		frappe.throw(_("Document access denied."), frappe.PermissionError)
	rows = []
	if kind:
		party = (
			"party_name"
			if kind == "Quotation"
			else "party"
			if kind == "Payment Entry"
			else "supplier"
			if kind in PURCHASE
			else "customer"
		)
		amount = "paid_amount" if kind == "Payment Entry" else "grand_total"
		fields = ["name", "status", "docstatus", party, amount, "modified"]
		if kind != "Payment Entry":
			fields.append("currency")
		else:
			fields.append("paid_from_account_currency")
		rows = frappe.get_list(
			kind,
			filters={"rms_document_store": store, "company": context.company},
			or_filters={k: ["like", f"%{cstr(search)[:100]}%"] for k in ("name", party)} if search else None,
			fields=fields,
			order_by="modified desc",
			limit_page_length=60,
		)
		zero_prices = {}
		drafts = [r.name for r in rows if r.docstatus == 0]
		if kind != "Payment Entry" and drafts:
			child_type = frappe.get_meta(kind).get_field("items").options
			for item in frappe.get_all(
				child_type,
				filters={"parent": ["in", drafts], "parenttype": kind, "rate": 0},
				fields=["parent", "item_code"]
				+ (["is_free_item"] if frappe.get_meta(child_type).has_field("is_free_item") else []),
			):
				if not item.get("is_free_item"):
					zero_prices.setdefault(item.parent, []).append(item.item_code)
		rows = [
			dict(
				zero_prices=zero_prices.get(r.name, []),
				name=r.name,
				status=r.status,
				docstatus=r.docstatus,
				modified=str(r.modified),
				party=r[party],
				amount=r[amount],
				currency=r.get("currency") or r.get("paid_from_account_currency"),
			)
			for r in rows
		]
	session = pos.get_user_session(store)
	return dict(
		types=types,
		kind=kind,
		rows=rows,
		can_submit=bool(kind and frappe.has_permission(kind, "submit")),
		create=[dt for dt in ROOT if dt in types and frappe.has_permission(dt, "create")],
		targets=[
			dt for dt in TRANSITIONS.get(kind, {}) if dt in types and frappe.has_permission(dt, "create")
		],
		tenders=[r.mode_of_payment for r in session.payments if r.mode_of_payment != DEPOSIT_METHOD]
		if session and session.status == "Open"
		else [],
	)


@frappe.whitelist()
def lookup(store, kind, term="", purchase=0):
	store_context(store)
	if kind != "Sales Person":
		pos.require_pos_action("can_use_retail_documents")
	titles = {
		"Customer": "customer_name",
		"Supplier": "supplier_name",
		"Item": "item_name",
		"Sales Person": "sales_person_name",
	}
	if kind not in titles:
		frappe.throw(_("Invalid lookup."))
	filters = {"is_group": 0, "enabled": 1} if kind == "Sales Person" else {"disabled": 0}
	if kind == "Item":
		filters["is_purchase_item" if str(purchase) == "1" else "is_sales_item"] = 1
	title = titles[kind]
	return frappe.get_list(
		kind,
		filters=filters,
		or_filters={key: ["like", f"%{cstr(term)[:100]}%"] for key in ("name", title)},
		fields=["name", title + " as title"],
		order_by="name asc",
		limit_page_length=15,
	)


def _begin(store, target, request_id):
	pos.require_pos_action("can_use_retail_documents")
	session = current_session(store)
	frappe.has_permission(target, "create", throw=True)
	if frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("The shift has closed."))
	try:
		key = f"{session.name}:{UUID(cstr(request_id)).hex}"
	except ValueError:
		frappe.throw(_("Invalid document request ID."))
	return session, key


def _fingerprint(parts):
	return hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()


def _alias_key(target, key):
	return "Retail Doc " + _fingerprint([target, key])


def _remember_draft(target, key, doc, digest):
	if doc.rms_request_fingerprint != digest:
		frappe.throw(
			_(
				"An open draft with different details already exists: {0}. Review it before continuing."
			).format(doc.name)
		)
	alias = frappe.get_doc(
		dict(
			doctype="Integration Request",
			integration_request_service="Retail Document",
			reference_doctype=target,
			reference_docname=doc.name,
			status="Completed",
		)
	)
	alias.flags._name = _alias_key(target, key)
	alias.insert(ignore_permissions=True)
	return doc.name


def _replay(target, key, store, digest, source_name=None, source_type=None):
	alias = _alias_key(target, key)
	name = frappe.db.get_value(target, {"rms_document_key": key}) or frappe.db.get_value(
		"Integration Request", alias, "reference_docname"
	)
	if name:
		doc = frappe.get_doc(target, name)
		doc.check_permission("read")
		if (
			doc.rms_request_fingerprint != digest
			or doc.rms_document_store != store
			or doc.rms_source_name != source_name
			or doc.rms_source_type != source_type
		):
			frappe.throw(_("Document request conflicts with an earlier request."))
		return name


@frappe.whitelist(methods=["POST"])
def create(store, kind, party, items, date, request_id, brand=None, order_type=None):
	if kind not in ROOT:
		frappe.throw(_("Choose a quotation, sales order or purchase order."))
	session, key = _begin(store, kind, request_id)
	digest = _fingerprint(
		[
			kind,
			store,
			party,
			date,
			frappe.parse_json(items),
			*([brand, order_type] if brand or order_type else []),
		]
	)
	if name := _replay(kind, key, store, digest):
		return name
	context = frappe.get_cached_doc("Store", store)
	rows = frappe.parse_json(items)
	if not isinstance(rows, list) or not 1 <= len(rows) <= 200:
		frappe.throw(_("Add between one and 200 items."))
	buying = kind == "Purchase Order"
	party_doc = frappe.get_doc("Supplier" if buying else "Customer", party)
	party_doc.check_permission("read")
	if party_doc.disabled:
		frappe.throw(_("Choose an active trading partner."))
	doc = frappe.new_doc(kind)
	doc.update(
		dict(
			company=context.company,
			transaction_date=nowdate(),
			rms_document_store=store,
			rms_document_key=key,
			rms_request_fingerprint=digest,
		)
	)
	due = getdate(date)
	if due < getdate(nowdate()):
		frappe.throw(_("The document date must be today or later."))
	if kind == "Quotation":
		doc.update(dict(quotation_to="Customer", party_name=party, valid_till=due))
	elif buying:
		doc.update(dict(supplier=party, schedule_date=due))
	else:
		doc.update(dict(customer=party, delivery_date=due))
	pricing = None
	if not buying:
		from rms.api import retail_pricing

		pricing = retail_pricing.context(party, session)
		list_currency = frappe.get_cached_value("Price List", pricing.price_list, "currency")
		doc.update(
			dict(
				selling_price_list=pricing.price_list,
				price_list_currency=list_currency,
				currency=pricing.currency,
				conversion_rate=pricing.conversion_rate,
				plc_conversion_rate=retail_pricing.exchange(
					list_currency, pricing.base_currency, pricing.transaction_date
				),
			)
		)
	for row in rows:
		item = frappe.get_doc("Item", row.get("item_code"))
		item.check_permission("read")
		qty = flt(row.get("qty"))
		if (
			not 0 < qty <= 1e9
			or item.disabled
			or not item.get("is_purchase_item" if buying else "is_sales_item")
		):
			frappe.throw(_("Select an active item and a positive quantity."))
		doc.append(
			"items",
			dict(
				item_code=item.name,
				qty=qty,
				warehouse=context.default_warehouse,
				delivery_date=due,
				schedule_date=due,
			),
		)
	doc.run_method("set_missing_values")
	if pricing and brand and order_type:
		apply_register_prices(doc, pricing, store, brand, order_type)
	doc.insert()
	return doc.name


def apply_register_prices(doc, pricing, store, brand, order_type):
	"""Keep catalog documents consistent with register UOM, currency, tax and customer pricing."""
	from rms.api import retail_inventory, retail_pricing
	from rms.taxes import apply_order_tax_template

	if brand not in {b["name"] for b in pos.get_brands(store)}:
		frappe.throw(_("Choose an assigned brand."), frappe.PermissionError)
	kinds = {r["name"]: r for r in pos.get_order_types(store)}
	if order_type not in kinds:
		frappe.throw(_("Choose an assigned sale type."), frappe.PermissionError)
	apply_order_tax_template(doc, kinds[order_type]["tax_template"])
	resolved = []
	for item in doc.items:
		product = frappe.db.get_value("Selling Product", {"item": item.item_code, "enabled": 1})
		if product:
			product, _session = retail_inventory.scoped_product(product, store, brand, order_type)
			price = product.resolve_price(store, order_type, brand)
			factor, rate = retail_inventory.unit_price(product, item.uom, None, price)
			price_list = price["price_list"]
		else:
			factor, rate, price_list = (
				item.conversion_factor or 1,
				item.price_list_rate or item.rate or 0,
				pricing.price_list,
			)
			# Native rows already express the list rate in transaction currency.
			rate /= retail_pricing.invoice_rate(
				pricing, frappe.get_cached_value("Price List", price_list, "currency")
			)
		resolved.append(
			(
				frappe._dict(
					item=item.item_code,
					qty=item.qty,
					uom=item.uom,
					warehouse=item.warehouse,
					stock_factor=factor,
					selling_price=rate,
					price_list=price_list,
				),
				[],
			)
		)
	retail_pricing.apply_line_prices(pricing, resolved)
	doc.ignore_pricing_rule = 1
	for item, (priced, _) in zip(doc.items, resolved):
		item.rate = item.price_list_rate = priced.selling_price
		item.discount_amount = item.discount_percentage = item.margin_rate_or_amount = 0
		item.margin_type = ""


def _quotation_balance(source):
	# Quotation's standard ordered quantity covers orders only. Direct invoices carry
	# their own line reference, including when the same item appears on multiple rows.
	lines = {r.name: flt(r.qty) for r in source.items}
	for row, qty in frappe.db.sql(
		"""
		select quotation_item, qty from `tabSales Order Item`
		where quotation_item in %(lines)s and docstatus=1 for update
	""",
		{"lines": list(lines)},
	):
		lines[row] -= flt(qty)
	for row, qty in frappe.db.sql(
		"""
		select rms_quotation_item, qty from `tabSales Invoice Item`
		where rms_quotation_item in %(lines)s and docstatus=1 for update
	""",
		{"lines": list(lines)},
	):
		lines[row] -= flt(qty)
	return lines


def _mapped(source, target):
	slug = frappe.scrub(source.doctype)
	mapper = frappe.get_attr(
		f"erpnext.{MODULES[source.doctype]}.doctype.{slug}.{slug}.{TRANSITIONS[source.doctype][target]}"
	)
	doc = mapper(source.name)
	if target == "Sales Order":
		doc.delivery_date = doc.delivery_date or nowdate()
		for row in doc.items:
			row.delivery_date = row.delivery_date or doc.delivery_date
	if source.doctype == "Quotation" and target == "Sales Invoice":
		rows = [r for r in source.items if not r.is_alternative]
		if len(rows) != len(doc.items):
			frappe.throw(_("The mapped quotation lines changed. Reload the quotation."))
		for origin, line in zip(rows, doc.items, strict=True):
			line.rms_quotation_item = origin.name
	if source.doctype == "Quotation":
		available = _quotation_balance(source)
		for line in list(doc.items):
			ref = line.quotation_item if target == "Sales Order" else line.rms_quotation_item
			line.qty = min(line.qty, available.get(ref, 0))
			if line.qty <= 0:
				doc.remove(line)
		doc.run_method("calculate_taxes_and_totals")
	if not doc.items:
		frappe.throw(_("There are no remaining items to convert."))
	if (source.doctype, target) in (
		("Delivery Note", "Sales Invoice"),
		("Purchase Receipt", "Purchase Invoice"),
	):
		doc.update_stock = 0
	return doc


@frappe.whitelist(methods=["POST"])
def convert(store, source_type, source_name, target, request_id, tender=None, reference=None):
	if target not in TRANSITIONS.get(source_type, {}):
		frappe.throw(_("Unsupported document transition."))
	session, key = _begin(store, target, request_id)
	source = frappe.get_doc(source_type, source_name, for_update=True)
	source.check_permission("read")
	if source.rms_document_store != store or source.company != frappe.get_cached_value(
		"Store", store, "company"
	):
		frappe.throw(_("Document is outside the selected store."), frappe.PermissionError)
	digest = _fingerprint(
		[
			store,
			source_type,
			source_name,
			target,
			tender if target == "Payment Entry" else None,
			reference if target == "Payment Entry" else None,
		]
	)
	if name := _replay(target, key, store, digest, source_name, source_type):
		return name
	if source.docstatus != 1 or source.status in {"Closed", "Cancelled", "Lost", "On Hold", "Stopped"}:
		frappe.throw(_("Submit an active source document before converting it."))
	filters = dict(rms_document_store=store, rms_source_name=source_name, rms_source_type=source_type)
	if existing := frappe.db.get_value(target, dict(filters, docstatus=0), "name", for_update=True):
		doc = frappe.get_doc(target, existing)
		doc.check_permission("read")
		return _remember_draft(target, key, doc, digest)
	if target == "Payment Entry":
		from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
		from rms.expenses import _get_expense_payment_account

		if tender not in {r.mode_of_payment for r in session.payments} - {DEPOSIT_METHOD}:
			frappe.throw(_("Choose a payment method from the current register."))
		if source_type == "Purchase Invoice":
			pos.require_pos_action("can_payout")
		account = _get_expense_payment_account(source.company, tender)
		doc = get_payment_entry(source_type, source_name, bank_account=account)
		doc.update(
			dict(
				mode_of_payment=tender,
				rms_document_session=session.name,
				reference_no=cstr(reference).strip()[:140],
			)
		)
		if not doc.references or any(
			r.reference_name != source_name or r.reference_doctype != source_type for r in doc.references
		):
			frappe.throw(_("No open balance is available to allocate to this document."))
	else:
		doc = _mapped(source, target)
	doc.update(dict(rms_document_key=key, rms_request_fingerprint=digest, **filters))
	doc.insert()
	return doc.name


@frappe.whitelist(methods=["POST"])
def submit(store, kind, name, modified, accept_zero_prices=0):
	if kind not in TYPES:
		frappe.throw(_("Unknown retail document."))
	pos.require_pos_action("can_use_retail_documents")
	session = current_session(store)
	if frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("The shift has closed."))
	doc = frappe.get_doc(kind, name, for_update=True)
	doc.check_permission("read")
	doc.check_permission("submit")
	if doc.rms_document_store != store or doc.company != frappe.get_cached_value("Store", store, "company"):
		frappe.throw(_("Document is outside the selected store."), frappe.PermissionError)
	if doc.docstatus == 1:
		return doc.name
	if doc.docstatus or str(doc.modified) != modified:
		frappe.throw(_("This draft has changed. Refresh it before submitting."))
	if kind != "Payment Entry":
		unpriced = [row.item_code for row in doc.items if not row.rate and not row.get("is_free_item")]
		if unpriced and str(accept_zero_prices) != "1":
			frappe.throw(
				_("Review the zero-priced items before submitting: {0}").format(", ".join(unpriced))
			)
		if unpriced:
			doc.add_comment("Info", _("Accepted zero prices for {0}.").format(", ".join(unpriced)))
	doc.submit()
	return doc.name


def validate_document(doc, method=None):
	previous = doc.get_doc_before_save()
	if previous and previous.get("rms_document_store"):
		for field in (
			"rms_document_store",
			"rms_source_name",
			"rms_source_type",
			"rms_document_key",
			"rms_document_session",
		):
			if doc.get(field) != previous.get(field):
				frappe.throw(_("The originating retail document and store cannot be changed."))
	if not doc.get("rms_document_store"):
		return
	pos.require_pos_action("can_use_retail_documents")
	store = store_context(doc.rms_document_store)
	if doc.company != store.company:
		frappe.throw(_("Document company differs from the retail store."))
	if doc.get("items"):
		if not store.default_warehouse:
			frappe.throw(_("Configure a default warehouse for the retail store."))
		for item in doc.items:
			if item.get("warehouse") and item.warehouse != store.default_warehouse:
				frappe.throw(_("Choose the selected store's warehouse for every item."))
	if doc.rms_source_type:
		if doc.doctype not in TRANSITIONS.get(doc.rms_source_type, {}):
			frappe.throw(_("Unsupported document transition."))
		source = frappe.get_doc(doc.rms_source_type, doc.rms_source_name, for_update=True)
		source.check_permission("read")
		if source.docstatus != 1 or source.rms_document_store != store.name or source.company != doc.company:
			frappe.throw(_("Choose a submitted source document in this store."))
		party_field = "supplier" if source.doctype in PURCHASE else "customer"
		party = source.party_name if source.doctype == "Quotation" else source.get(party_field)
		target_party = doc.party if doc.doctype == "Payment Entry" else doc.get(party_field)
		if party != target_party:
			frappe.throw(_("Keep the customer or supplier from the originating document."))
	if doc.rms_source_type and doc.doctype != "Payment Entry":
		field = {
			("Quotation", "Sales Order"): "quotation_item",
			("Quotation", "Sales Invoice"): "rms_quotation_item",
			("Sales Order", "Delivery Note"): "so_detail",
			("Sales Order", "Sales Invoice"): "so_detail",
			("Delivery Note", "Sales Invoice"): "dn_detail",
			("Purchase Order", "Purchase Receipt"): "purchase_order_item",
			("Purchase Order", "Purchase Invoice"): "po_detail",
			("Purchase Receipt", "Purchase Invoice"): "pr_detail",
		}[source.doctype, doc.doctype]
		source_lines = {r.name: r for r in source.items}
		remaining = _quotation_balance(source) if source.doctype == "Quotation" else None
		for item in doc.items:
			line = source_lines.get(item.get(field))
			if not line or item.item_code != line.item_code:
				frappe.throw(_("Keep the original source line on every converted item."))
			if remaining is not None:
				remaining[line.name] -= flt(item.qty)
				if (
					item.uom != line.uom
					or flt(item.qty) <= 0
					or flt(remaining[line.name], item.precision("qty")) < 0
				):
					frappe.throw(
						_("A converted quotation line cannot exceed the remaining quoted quantity.")
					)
	if doc.get("update_stock") and any(
		r.get("delivery_note") or r.get("purchase_receipt") for r in doc.get("items", [])
	):
		frappe.throw(_("Stock was posted by the linked delivery or receipt. Turn off Update Stock."))
	if doc.doctype != "Payment Entry" or not doc.get("rms_document_session"):
		return
	from rms.expenses import _get_expense_payment_account

	session = frappe.get_doc("Cashier Session", doc.rms_document_session, for_update=True)
	if session.status != "Open" or session.store != store.name or session.user != frappe.session.user:
		frappe.throw(_("The originating register shift must be open to change this payment."))
	expected_type = "Pay" if doc.rms_source_type == "Purchase Invoice" else "Receive"
	if doc.payment_type != expected_type:
		frappe.throw(_("Payment direction differs from the originating document."))
	if doc.payment_type == "Pay":
		pos.require_pos_action("can_payout")
	account = _get_expense_payment_account(doc.company, doc.mode_of_payment)
	if (
		doc.paid_from if doc.payment_type == "Pay" else doc.paid_to
	) != account or doc.mode_of_payment not in {r.mode_of_payment for r in session.payments}:
		frappe.throw(_("Choose the register account for the selected payment method."))
	if (
		flt(doc.unallocated_amount)
		or not doc.references
		or any(
			flt(r.allocated_amount) <= 0
			or (r.reference_doctype, r.reference_name) != (doc.rms_source_type, doc.rms_source_name)
			for r in doc.references
		)
	):
		frappe.throw(_("Allocate this payment to its originating document."))
