"""Direct purchasing from a store's submitted material request."""

import math

import frappe
from frappe import _
from frappe.utils import cstr, flt

from rms.api import pos


def _source(store, name, lock=False):
	from rms.api.retail_documents import store_context

	context = store_context(store)
	source = frappe.get_doc("Material Request", name, for_update=lock)
	source.check_permission("read")
	if source.rms_document_store != store or source.company != context.company:
		frappe.throw(_("Material request is outside this store."), frappe.PermissionError)
	_check_status(source)
	return source


def _check_status(source):
	if (
		source.material_request_type != "Purchase"
		or source.docstatus != 1
		or source.status
		in (
			"Stopped",
			"Cancelled",
			"Closed",
			"On Hold",
		)
	):
		frappe.throw(_("Choose an active, submitted purchase material request."))


def available_rows(source):
	# Ordered quantities already reserve units for purchases through a PO. Count
	# only independent receipts/invoices, avoiding duplicate native document chains.
	consumed = {}
	locking = " for update" if source.flags.for_update else ""
	for table, condition in (
		("tabPurchase Receipt Item", "coalesce(purchase_order, '') = ''"),
		(
			"tabPurchase Invoice Item",
			"coalesce(purchase_order, '') = '' and coalesce(purchase_receipt, '') = ''",
		),
	):
		for line, qty in frappe.db.sql(
			f"""select material_request_item, sum(stock_qty) from `{table}`
				where docstatus=1 and material_request=%s and {condition} group by material_request_item{locking}""",
			source.name,
		):
			consumed[line] = consumed.get(line, 0) + flt(qty)

	rows = []
	for line in source.items:
		factor = flt(line.conversion_factor) or 1
		qty = flt(
			(flt(line.stock_qty) - flt(line.ordered_qty) - max(0, consumed.get(line.name, 0))) / factor,
			line.precision("qty"),
		)
		if qty > 0:
			rows.append(
				frappe._dict(
					material_request_item=line.name,
					item_code=line.item_code,
					item_name=line.item_name,
					qty=qty,
					uom=line.uom,
					rate=flt(line.rate),
				)
			)
	return rows


@frappe.whitelist()
def preview(store, source_name):
	from rms.api.retail_register import current_session

	pos.require_pos_action("can_use_retail_documents")
	current_session(store)
	frappe.has_permission("Purchase Invoice", "create", throw=True)
	return available_rows(_source(store, source_name))


def validate_link(doc, source):
	_check_status(source)
	if not doc.update_stock or doc.is_return:
		frappe.throw(_("Receive the requested items on a stock-updating purchase invoice."))
	lines = {row.name: row for row in source.items}
	remaining = {row.material_request_item: row.qty for row in available_rows(source)}
	for item in doc.items:
		line = lines.get(item.material_request_item)
		if (
			not line
			or item.material_request != source.name
			or line.item_code != item.item_code
			or item.uom != line.uom
			or flt(item.conversion_factor) != flt(line.conversion_factor)
			or item.warehouse != line.warehouse
			or item.purchase_order
			or item.purchase_receipt
			or flt(item.rate) <= 0
			or flt(item.qty) <= 0
			or flt(item.rejected_qty)
		):
			frappe.throw(_("Keep the original item, unit and warehouse on each requested line."))
		remaining[line.name] = remaining.get(line.name, 0) - flt(item.qty)
		if flt(remaining[line.name], line.precision("qty")) < 0:
			frappe.throw(_("Quantity exceeds the open request for {0}.").format(item.item_code))


def convert(
	store, source_type, source_name, target, request_id, supplier, items=None, date=None, reference=None
):
	from rms.api.retail_documents import _begin, _fingerprint, _replay

	if (source_type, target) != ("Material Request", "Purchase Invoice"):
		frappe.throw(_("Choose a material request to invoice."))
	session, key = _begin(store, target, request_id)
	selected = frappe.parse_json(items) if items is not None else None
	digest = _fingerprint([store, source_name, supplier, selected, date, reference])
	if name := _replay(target, key, store, digest, source_name, source_type):
		return name

	source = _source(store, source_name, lock=True)
	filters = dict(rms_document_store=store, rms_source_name=source_name, rms_source_type=source_type)
	if existing := frappe.db.get_value(target, dict(filters, docstatus=0), "name", for_update=True):
		doc = frappe.get_doc(target, existing, for_update=True)
		doc.check_permission("read")
		if doc.rms_document_key == key and doc.rms_request_fingerprint == digest:
			return doc.name
		frappe.throw(
			_("Review the existing draft purchase invoice {0} before creating another.").format(doc.name)
		)

	doc = build_invoice(source, session, supplier, selected, date, reference)
	doc.update(dict(rms_document_key=key, rms_request_fingerprint=digest))
	doc.insert()
	return doc.name


def build_invoice(source, session, supplier, selected, date, reference):
	from rms.api.retail_documents import posting_date

	party = frappe.get_doc("Supplier", supplier)
	party.check_permission("read")
	if party.disabled:
		frappe.throw(_("Choose an active supplier."))
	filters = dict(
		rms_document_store=source.rms_document_store,
		rms_source_name=source.name,
		rms_source_type=source.doctype,
	)
	open_rows = {r.material_request_item: r for r in available_rows(source)}
	if selected is None:
		selected = list(open_rows.values())
	if not isinstance(selected, list) or not 1 <= len(selected) <= 200:
		frappe.throw(_("Choose open request lines to invoice."))
	doc = frappe.new_doc("Purchase Invoice")
	doc.update(
		dict(
			company=source.company,
			supplier=party.name,
			update_stock=1,
			posting_date=posting_date({"posting_date": date}, session),
			set_posting_time=1,
			bill_no=cstr(reference).strip()[:140],
			**filters,
		)
	)
	lines = {r.name: r for r in source.items}
	for selection in selected:
		line_id = selection.get("material_request_item") if isinstance(selection, dict) else None
		pending = open_rows.pop(line_id, None)
		if not pending:
			frappe.throw(_("Choose each open request line once."))
		qty, rate = flt(selection.get("qty")), flt(selection.get("rate", pending.rate))
		if not 0 < qty <= pending.qty or not math.isfinite(rate) or rate <= 0:
			frappe.throw(_("Review the invoice quantity and rate for {0}.").format(pending.item_code))
		line = lines[line_id]
		doc.append(
			"items",
			dict(
				item_code=line.item_code,
				uom=line.uom,
				conversion_factor=line.conversion_factor,
				warehouse=line.warehouse,
				qty=qty,
				rate=rate,
				price_list_rate=rate,
				material_request=source.name,
				material_request_item=line_id,
			),
		)
	doc.run_method("set_missing_values")
	return doc
