"""Linked ERPNext documents initiated from the retail register."""

import hashlib
import json
import math
from uuid import UUID

import frappe
from frappe import _
from frappe.utils import cint, cstr, flt, getdate, nowdate

from rms.api import pos
from rms.api.retail_register import current_session

SALES = ("Quotation", "Sales Order", "Delivery Note", "Sales Invoice")
PURCHASE = ("Purchase Order", "Purchase Receipt", "Purchase Invoice")
HISTORY_PAGE_SIZE = 60
SUPPLIER_PAGE_SIZE = 40
REGISTER_TYPES = ("Material Request", "Purchase Invoice")
TYPES = (*SALES, *PURCHASE, "Payment Entry")
TRANSITIONS = {
	"Quotation": {
		"Sales Order": "make_sales_order",
		"Sales Invoice": "make_sales_invoice",
	},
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


def install():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	def field(name, label, kind="Data", options=None, **kw):
		return dict(
			fieldname=name,
			label=label,
			fieldtype=kind,
			options=options,
			no_copy=1,
			**kw,
		)

	fields = {
		dt: [
			field(
				"rms_document_store",
				"Retail Store",
				"Link",
				"Store",
				read_only=1,
				search_index=1,
			),
			field(
				"rms_source_type",
				"Retail Source Type",
				"Link",
				"DocType",
				read_only=1,
				hidden=1,
			),
			field(
				"rms_source_name",
				"Retail Source Document",
				"Dynamic Link",
				"rms_source_type",
				read_only=1,
			),
			field(
				"rms_request_fingerprint",
				"Retail Document Fingerprint",
				read_only=1,
				hidden=1,
			),
			field(
				"rms_document_key",
				"Retail Document Request",
				read_only=1,
				hidden=1,
				unique=1,
			),
		]
		for dt in (*TYPES, "Material Request")
	}
	fields["Payment Entry"].append(
		field(
			"rms_document_session",
			"Retail Payment Session",
			"Link",
			"Cashier Session",
			read_only=1,
		)
	)
	fields["Sales Invoice Item"] = [
		field(
			"rms_quotation_item",
			"Quotation Line Reference",
			read_only=1,
			search_index=1,
		)
	]
	fields["Store"] = [
		field(
			"rms_invoice_detail_labels",
			"Additional retail invoice fields",
			"Small Text",
			description="One optional text field label per line, up to eight labels.",
			insert_after="retail_return_days",
		)
	]
	fields["POS Invoice"] = [
		field("rms_authorization_reference", "Authorization Reference", read_only=1),
		field(
			"rms_transaction_metadata",
			"Additional Transaction Details",
			"Code",
			"JSON",
			read_only=1,
		),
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
def workspace(store, kind=None, search="", start=0, status="", from_date=None, to_date=None, include_rows=1):
	pos.require_pos_action("can_use_retail_documents")
	context = store_context(store)
	types = [dt for dt in REGISTER_TYPES if frappe.has_permission(dt, "read")]
	kind = kind or ("Purchase Invoice" if "Purchase Invoice" in types else next(iter(types), None))
	if kind and kind not in types:
		frappe.throw(_("Document access denied."), frappe.PermissionError)
	rows = []
	has_more = False
	if kind and cint(include_rows):
		request = kind == "Material Request"
		party = "owner" if request else "supplier"
		date_field = "transaction_date" if request else "posting_date"
		filters = {"rms_document_store": store, "company": context.company}
		if status:
			filters["status"] = cstr(status)[:140]
		first = getdate(from_date) if from_date else None
		last = getdate(to_date) if to_date else None
		if (from_date and first is None) or (to_date and last is None):
			frappe.throw(_("Enter a valid date range."))
		if first and last:
			if first > last:
				frappe.throw(_("The end date must be on or after the start date."))
			filters[date_field] = ["between", [first, last]]
		elif first:
			filters[date_field] = [">=", first]
		elif last:
			filters[date_field] = ["<=", last]
		rows = frappe.get_list(
			kind,
			filters=filters,
			or_filters={k: ["like", f"%{cstr(search)[:100]}%"] for k in (("name", party) if request else ("name", party, "bill_no"))} if search else None,
			fields=["name", "status", "docstatus", "modified", party + " as party"]
			+ (
				["per_received", "transaction_date as date", "schedule_date"]
				if request
				else [
					"grand_total as amount",
					"posting_date as date",
					"bill_no",
					"rounded_total",
					"currency",
					"rms_source_name",
					"outstanding_amount",
				]
			),
			order_by="modified desc, name desc",
			limit_start=max(0, cint(start)),
			limit_page_length=HISTORY_PAGE_SIZE + 1,
		)
		has_more = len(rows) > HISTORY_PAGE_SIZE
		rows = rows[:HISTORY_PAGE_SIZE]
		if not request:
			for row in rows:
				row.amount = row.rounded_total or row.amount
		if request and rows:
			quantities = dict(
				frappe.db.sql(
					"""select parent, sum(qty) from `tabMaterial Request Item`
				where parent in %(names)s group by parent""",
					{"names": [r.name for r in rows]},
				)
			)
			for row in rows:
				row.update(dict(amount=flt(quantities.get(row.name)), currency=""))
	from rms.api.retail_purchase_payment import tender_options

	tenders, bank_tenders = tender_options(context)
	return dict(
		types=types,
		kind=kind,
		rows=rows,
		has_more=has_more,
		statuses={dt: list(filter(None, frappe.get_meta(dt).get_field("status").options.splitlines())) for dt in types},
		can_create_supplier=bool(frappe.has_permission("Supplier", "create")),
		can_submit=bool(kind and frappe.has_permission(kind, "submit")),
		can_write=bool(kind and frappe.has_permission(kind, "write")),
		create=[
			dt
			for dt in types
			if frappe.has_permission(dt, "create")
			and (dt != "Material Request" or frappe.has_permission(dt, "submit"))
		],
		targets=["Purchase Invoice"]
		if kind == "Material Request"
		and "Purchase Invoice" in types
		and frappe.has_permission("Purchase Invoice", "create")
		else [],
		tenders=tenders,
		bank_tenders=bank_tenders,
		currency=frappe.get_cached_value("Company", context.company, "default_currency"),
		can_post_purchase=bool(frappe.has_permission("Purchase Invoice", "submit")),
	)


@frappe.whitelist()
def purchasing_metrics(store):
	pos.require_pos_action("can_use_retail_documents")
	context = store_context(store)
	scope = {"rms_document_store": store, "company": context.company}

	def count(kind, **filters):
		return frappe.get_list(
			kind, filters={**scope, **filters}, fields=["count(name) as total"], order_by=""
		)[0].total

	metrics = {}
	if frappe.has_permission("Purchase Invoice", "read"):
		kind = "Purchase Invoice"
		metrics["invoices"] = {
			"total": count(kind),
			"drafts": count(kind, docstatus=0),
			"outstanding": count(kind, docstatus=1, outstanding_amount=[">", 0]),
		}
	if frappe.has_permission("Material Request", "read"):
		kind = "Material Request"
		metrics["requests"] = {
			"total": count(kind),
			"drafts": count(kind, docstatus=0),
			"awaiting_receipt": count(
				kind, docstatus=1, per_received=["<", 100],
				status=["not in", ["Cancelled", "Stopped", "Closed", "On Hold", "Received"]],
			),
		}
	return metrics


@frappe.whitelist()
def purchase_invoice_details(store, name):
	pos.require_pos_action("can_use_retail_documents")
	context = store_context(store)
	doc = frappe.get_doc("Purchase Invoice", name)
	doc.check_permission("read")
	if doc.rms_document_store != store or doc.company != context.company:
		frappe.throw(_("Document is outside the selected store."), frappe.PermissionError)
	return dict(
		supplier=doc.supplier_name or doc.supplier,
		date=doc.posting_date,
		reference=doc.bill_no,
		due_date=doc.due_date,
		status=doc.status,
		docstatus=int(doc.docstatus),
		modified=str(doc.modified),
		currency=doc.currency,
		subtotal=doc.net_total,
		taxes=doc.total_taxes_and_charges,
		rounding=doc.rounding_adjustment if doc.rounded_total else 0,
		total=doc.rounded_total or doc.grand_total,
		outstanding=doc.outstanding_amount if doc.docstatus == 1 else None,
		can_edit=doc.docstatus == 0 and doc.has_permission("write"),
		can_submit=doc.docstatus == 0 and doc.has_permission("submit"),
		items=[
			dict(code=row.item_code, title=row.item_name, qty=row.qty, uom=row.uom,
			     barcode=row.get("barcode"), rate=row.rate, amount=row.amount)
			for row in doc.items
		],
	)


@frappe.whitelist()
def suppliers(store, term="", start=0):
	pos.require_pos_action("can_use_retail_documents")
	store_context(store)
	term = cstr(term).strip()[:140]
	rows = frappe.get_list(
		"Supplier",
		filters={"disabled": 0},
		or_filters={field: ["like", f"%{term}%"] for field in ("name", "supplier_name")} if term else None,
		fields=["name", "supplier_name as title"],
		order_by="supplier_name asc, name asc",
		limit_start=max(0, cint(start)),
		limit_page_length=SUPPLIER_PAGE_SIZE + 1,
	)
	return dict(rows=rows[:SUPPLIER_PAGE_SIZE], has_more=len(rows) > SUPPLIER_PAGE_SIZE)


@frappe.whitelist()
def supplier_groups(store):
	pos.require_pos_action("can_use_retail_documents")
	store_context(store)
	frappe.has_permission("Supplier", "create", throw=True)
	return frappe.get_list(
		"Supplier Group", filters={"is_group": 0}, pluck="name", order_by="name asc", limit_page_length=0
	)


@frappe.whitelist(methods=["POST"])
def create_supplier(store, supplier_name, supplier_group, supplier_type):
	pos.require_pos_action("can_use_retail_documents")
	store_context(store)
	frappe.has_permission("Supplier", "create", throw=True)
	supplier_name = cstr(supplier_name).strip()
	if not supplier_name or len(supplier_name) > 140:
		frappe.throw(_("Enter a supplier name of up to 140 characters."))
	if supplier_type not in ("Company", "Individual", "Partnership"):
		frappe.throw(_("Choose a supplier type."))
	if not isinstance(supplier_group, str) or not supplier_group or not frappe.get_list(
		"Supplier Group", filters={"name": supplier_group, "is_group": 0}, pluck="name", limit_page_length=1
	):
		frappe.throw(_("Choose an available supplier group."))
	doc = frappe.new_doc("Supplier")
	doc.update(dict(supplier_name=supplier_name, supplier_group=supplier_group, supplier_type=supplier_type))
	doc.insert()
	return dict(name=doc.name, title=doc.supplier_name)


@frappe.whitelist()
def lookup(store, kind, term="", purchase=0):
	store_context(store)
	if kind != "Sales Person":
		pos.require_pos_action("can_use_retail_documents")
	titles = {
		"Supplier": "supplier_name",
		"Item": "item_name",
		"Sales Person": "sales_person_name",
	}
	if kind not in titles:
		frappe.throw(_("Invalid lookup."))
	filters = {"is_group": 0, "enabled": 1} if kind == "Sales Person" else {"disabled": 0}
	if kind == "Item":
		filters["is_purchase_item"] = 1
	title = titles[kind]
	fields = ["name", title + " as title"]
	if kind == "Item":
		fields.append("stock_uom as uom")
		scan = cstr(term).strip()
		if scan:
			barcode = frappe.db.get_value(
				"Item Barcode", {"barcode": scan, "parenttype": "Item"}, ["parent", "uom"], as_dict=True
			)
			exact = frappe.get_list(
				"Item", filters={**filters, "name": barcode.parent if barcode else scan}, fields=fields
			)
			if exact:
				if barcode:
					exact[0].update(dict(barcode=scan, uom=barcode.uom or exact[0].uom))
				return exact
	return frappe.get_list(
		kind,
		filters=filters,
		or_filters={key: ["like", f"%{cstr(term)[:100]}%"] for key in ("name", title)},
		fields=fields,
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
def create(store, kind, party=None, items=None, date=None, request_id=None, reference=None):
	if kind not in REGISTER_TYPES:
		frappe.throw(_("Choose a material request or purchase invoice."))
	session, key = _begin(store, kind, request_id)
	submit_request = kind == "Material Request"
	if submit_request:
		frappe.has_permission(kind, "submit", throw=True)
	rows = frappe.parse_json(items)
	digest = _fingerprint([kind, store, party, date, rows] + ([reference] if reference else []))
	if name := _replay(kind, key, store, digest):
		if submit_request:
			doc = frappe.get_doc(kind, name, for_update=True)
			if doc.docstatus == 0:
				doc.submit()
		return name
	doc = _new_document(session, store, kind, party, rows, date, reference)
	doc.update(dict(rms_document_key=key, rms_request_fingerprint=digest))
	if submit_request:
		frappe.db.savepoint("retail_material_request")
		try:
			doc.insert()
			doc.submit()
		except Exception:
			frappe.db.rollback(save_point="retail_material_request")
			raise
	else:
		doc.insert()
	return doc.name


def _new_document(session, store, kind, party, rows, date, reference=None):
	context = frappe.get_cached_doc("Store", store)
	if not isinstance(rows, list) or not 1 <= len(rows) <= 200:
		frappe.throw(_("Add between one and 200 items."))
	doc = frappe.new_doc(kind)
	doc.update(
		dict(
			company=context.company,
			rms_document_store=store,
		)
	)
	request = kind == "Material Request"
	if request:
		due = getdate(date or nowdate())
		if due < getdate(nowdate()):
			frappe.throw(_("Choose today or later for the required date."))
		doc.update(
			dict(
				material_request_type="Purchase",
				transaction_date=nowdate(),
				schedule_date=due,
			)
		)
	else:
		if not party:
			frappe.throw(_("Choose a supplier."))
		supplier = frappe.get_doc("Supplier", party)
		supplier.check_permission("read")
		if supplier.disabled:
			frappe.throw(_("Choose an active supplier."))
		doc.update(
			dict(
				supplier=party,
				bill_no=cstr(reference).strip()[:140],
				posting_date=posting_date({"posting_date": date}, session),
				set_posting_time=1,
				update_stock=1,
			)
		)
	for row in rows:
		if not isinstance(row, dict) or not row.get("item_code"):
			frappe.throw(_("Choose a purchase item."))
		item = frappe.get_doc("Item", row["item_code"])
		item.check_permission("read")
		qty = flt(row.get("qty"))
		if not 0 < qty <= 1e9 or item.disabled or not item.is_purchase_item:
			frappe.throw(_("Select an active purchase item and a positive quantity."))
		uom = row.get("uom") or item.stock_uom
		factor = (
			1
			if uom == item.stock_uom
			else next((flt(unit.conversion_factor) for unit in item.uoms if unit.uom == uom), 0)
		)
		if factor <= 0:
			frappe.throw(_("Set up the purchase unit {0} for {1}.").format(uom, item.name))
		values = dict(
			item_code=item.name,
			qty=qty,
			warehouse=context.default_warehouse,
			uom=uom,
			stock_uom=item.stock_uom,
			conversion_factor=factor,
		)
		if request:
			values["schedule_date"] = due
		else:
			rate = flt(row.get("rate"))
			if not math.isfinite(rate) or rate <= 0:
				frappe.throw(_("Enter a positive purchase rate for every item."))
			values.update(rate=rate, price_list_rate=rate)
		doc.append("items", values)
	doc.run_method("set_missing_values")
	return doc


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


@frappe.whitelist(methods=["POST"])
def convert(
	store,
	source_type,
	source_name,
	target,
	request_id,
	supplier,
	items=None,
	date=None,
	reference=None,
):
	from rms.api import retail_request_invoice

	return retail_request_invoice.convert(
		store,
		source_type,
		source_name,
		target,
		request_id,
		supplier,
		items,
		date,
		reference,
	)


@frappe.whitelist(methods=["POST"])
def submit(
	store, kind, name, modified, accept_zero_prices=0, payments=None, request_id=None, expected_total=None
):
	if payments is not None:
		from rms.api.retail_purchase_payment import post_existing

		if kind != "Purchase Invoice":
			frappe.throw(_("Payments require a purchase invoice."))
		return post_existing(store, name, modified, payments, request_id, expected_total)
	if kind not in REGISTER_TYPES:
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
	if kind == "Purchase Invoice":
		unpriced = [row.item_code for row in doc.items if not row.rate and not row.get("is_free_item")]
		if unpriced and str(accept_zero_prices) != "1":
			frappe.throw(_("Review the zero-priced items before submitting: {0}").format(", ".join(unpriced)))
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
	if doc.doctype == "Material Request" and doc.material_request_type != "Purchase":
		frappe.throw(_("Retail material requests must be purchase requests."))
	if doc.doctype == "Purchase Invoice" and doc.rms_source_type == "Material Request":
		from rms.api.retail_request_invoice import validate_link

		source = frappe.get_doc("Material Request", doc.rms_source_name, for_update=True)
		source.check_permission("read")
		if source.docstatus != 1 or source.company != doc.company or source.rms_document_store != store.name:
			frappe.throw(_("Choose a submitted material request from this store."))
		validate_link(doc, source)
		return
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
					frappe.throw(_("A converted quotation line cannot exceed the remaining quoted quantity."))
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
	account = _get_expense_payment_account(doc.company, doc.mode_of_payment, session)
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


@frappe.whitelist(methods=["POST"])
def post_purchase(
	store, party, items, date, request_id, payments, source_name=None, reference=None, expected_total=None
):
	from rms.api.retail_purchase_payment import post

	return post(store, party, items, date, request_id, payments, source_name, reference, expected_total)


@frappe.whitelist(methods=["POST"])
def purchase_quote(store, party, items, date, source_name=None, reference=None):
	pos.require_pos_action("can_use_retail_documents")
	session = current_session(store)
	frappe.has_permission("Purchase Invoice", "create", throw=True)
	items = frappe.parse_json(items)
	if source_name:
		from rms.api.retail_request_invoice import build_invoice, _source

		source = _source(store, source_name)
		doc = build_invoice(source, session, party, items, date, reference)
	else:
		doc = _new_document(session, store, "Purchase Invoice", party, items, date, reference)
	doc.calculate_taxes_and_totals()
	return dict(total=doc.rounded_total or doc.grand_total, currency=doc.currency)
