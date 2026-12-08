"""Retail selling units, stock identifiers and scale labels."""

import re
from collections import defaultdict
from decimal import Decimal

import frappe
from frappe import _
from frappe.utils import flt, getdate, nowdate

from rms.api import pos
from rms.api.retail_register import current_session


def install_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields(
		{
			# Existing dispatch records still use these values. The Desk form uses Frappe’s CUPS fields.
			"Network Printer Settings": [
				{"fieldname": "rms_delivery_channel", "hidden": 1, "label": "POS Print Connection", "fieldtype": "Select",
				 "options": "Server CUPS\nWorkstation USB\nBrowser print dialog", "default": "Server CUPS", "insert_after": "printer_name",
				 "description": "Workstation USB uses the printer selected in POS Settings on each cashier computer."},
				{"fieldname": "rms_dot_width", "hidden": 1, "label": "Thermal printable width (dots)",
				"fieldtype": "Select", "options": "512\n576", "default": "512"}],
			"POS Profile": [
				{"fieldname": "rms_receipt_printer", "label": "Receipt Printer", "fieldtype": "Link",
				 "options": "Network Printer Settings", "insert_after": "print_format", "link_filters": "[]"},
				{"fieldname": "rms_auto_receipt", "label": "Print Receipt After Payment", "fieldtype": "Check",
				 "insert_after": "rms_receipt_printer", "depends_on": "rms_receipt_printer"},
				{
					"fieldname": "rms_scale_mask",
					"label": "Retail Scale Label Format",
					"fieldtype": "Data",
					"description": "Example: 21IIIIIWWWWWX. Digits are a fixed prefix, I identifies the item barcode, W encodes quantity or P encodes total price, optional X is the GS1 check digit.",
				},
				{
					"fieldname": "rms_scale_decimals",
					"label": "Scale Value Decimal Places",
					"fieldtype": "Int",
					"default": "3",
					"insert_after": "rms_scale_mask",
				},
				{
					"fieldname": "rms_scan_tracking",
					"label": "Find Retail Items by Serial or Batch Number",
					"fieldtype": "Check",
					"default": "0",
					"insert_after": "rms_scale_decimals",
				},
			]
		},
		update=True,
	)


def parse_label(raw, mask, decimals):
	if not mask:
		return None
	parts = re.fullmatch(r"([0-9]+)(I+)(W+|P+)(X?)", mask)
	if not parts or not 0 <= decimals <= 6:
		frappe.throw(_("Correct the scale label format on the POS Profile."))
	prefix, sku, value, checksum = parts.groups()
	if not raw.startswith(prefix):
		return None
	if len(raw) != len(mask) or not re.fullmatch(r"[0-9]+", raw):
		frappe.throw(_("The scale label has the wrong length or contains non-digits."))
	if (
		checksum
		and (sum(int(n) * (3 if i % 2 == 0 else 1) for i, n in enumerate(raw[-2::-1])) + int(raw[-1]))
		% 10
	):
		frappe.throw(_("The scale label check digit is invalid."))
	start = len(prefix) + len(sku)
	number = Decimal(raw[start : start + len(value)]).scaleb(-decimals)
	if number <= 0:
		frappe.throw(_("The scale label must have a positive value."))
	return raw[len(prefix) : start], value[0], number


def unit_factor(item, uom):
	if frappe.get_cached_value("Item", item, "stock_uom") == uom:
		return 1
	value = flt(
		frappe.db.get_value(
			"UOM Conversion Detail",
			{"parenttype": "Item", "parent": item, "uom": uom},
			"conversion_factor",
		)
	)
	if value <= 0:
		frappe.throw(_("No valid conversion for {0} in {1}.").format(item, uom))
	return value


def unit_price(product, uom, batch, price, date=None):
	date = date or nowdate()
	factor = unit_factor(product.item, uom)
	if uom != product.uom and (product.with_recipe or product.modifier_groups):
		frappe.throw(_("Use the configured selling unit for a product with a recipe or modifiers."))
	rates = frappe.db.sql(
		"""
		select price_list_rate from `tabItem Price`
		where selling=1 and item_code=%s and price_list=%s and uom=%s
			and ifnull(customer,'')='' and ifnull(supplier,'')=''
			and ifnull(batch_no,'') in ('',%s)
			and (valid_from is null or valid_from<=%s) and (valid_upto is null or valid_upto>=%s)
		order by ifnull(batch_no,'') desc, valid_from desc, creation desc limit 1
	""",
		(product.item, price["price_list"], uom, batch or "", date, date),
	)
	return factor, flt(rates[0][0]) if rates else flt(price["selling_price"]) * factor / unit_factor(
		product.item, product.uom
	)


def scoped_product(name, store, brand, order_type):
	session = current_session(store)
	if brand not in {r["name"] for r in pos.get_brands(store)} or order_type not in {
		r["name"] for r in pos.get_order_types(store)
	}:
		frappe.throw(_("Invalid retail context."), frappe.PermissionError)
	product = frappe.get_doc("Selling Product", name)
	if (
		not product.enabled
		or product.product_category not in pos.get_menu_category_ids(brand)
		or (product.is_modifier and not product.can_be_sold_separately)
		or (product.store_availability and store not in {r.store for r in product.store_availability})
		or any(
			r.store == store and r.order_type == order_type for r in product.store_order_type_exclusions
		)
	):
		frappe.throw(_("Product is unavailable for this register."))
	return product, session


def batch_options(item, warehouse, returning=False):
	from erpnext.stock.doctype.serial_and_batch_bundle.serial_and_batch_bundle import (
		get_batch_qty_for_stock,
	)

	if not warehouse:
		return []
	qty = {
		r.batch_no: flt(r.qty)
		for r in get_batch_qty_for_stock(item_code=item, warehouse=warehouse)
		if r.qty > 0
	}
	filters = {"item": item, "disabled": 0}
	if not returning:
		if not qty:
			return []
		filters["name"] = ["in", list(qty)]
	batches = frappe.get_all("Batch", filters=filters, fields=["name", "expiry_date"])
	return sorted(
		[
			{"name": b.name, "expiry": b.expiry_date, "available": qty.get(b.name, 0)}
			for b in batches
			if returning or not b.expiry_date or getdate(b.expiry_date) >= getdate()
		],
		key=lambda b: (not b["expiry"], str(b["expiry"]), b["name"]),
	)


@frappe.whitelist()
def details(product, store, brand, order_type, uom=None, batch=None, returning=0):
	doc, _session = scoped_product(product, store, brand, order_type)
	config = pos.get_product_configuration(product, store, brand, order_type)
	if doc.has_options:
		return config
	item = frappe.get_cached_doc("Item", doc.item)
	uom = uom or doc.uom
	warehouse = doc.get_effective_defaults(store)["warehouse"]
	if frappe.utils.cint(returning):
		pos.require_pos_capability("can_return_without_invoice")
	batches = (
		batch_options(item.name, warehouse, frappe.utils.cint(returning)) if item.has_batch_no else []
	)
	price = doc.resolve_price(store, order_type, brand)
	factor, rate = unit_price(doc, uom, batch, price)
	config.update(
		price=rate,
		price_list=price["price_list"],
		stock_uom=item.stock_uom,
		uom=uom,
		default_uom=doc.uom,
		item_code=item.name,
		warehouse=warehouse,
		whole=bool(frappe.get_cached_value("UOM", uom, "must_be_whole_number")),
		factor=factor,
		has_serial=bool(item.has_serial_no),
		has_batch=bool(item.has_batch_no),
		batches=batches,
	)
	config["must_be_whole_number"] = config["whole"]
	return config


@frappe.whitelist()
def scan(code, store, brand, order_type, returning=0):
	session = current_session(store)
	raw = str(code).strip()
	if not raw or len(raw) > 140:
		frappe.throw(_("Enter a valid item code or barcode."))
	profile = frappe.get_cached_doc("POS Profile", session.pos_profile)
	barcode = frappe.db.get_value("Item Barcode", {"barcode": raw}, ["parent", "uom"], as_dict=True)
	label = (
		None
		if barcode
		else parse_label(raw, profile.get("rms_scale_mask"), int(profile.get("rms_scale_decimals") or 0))
	)
	lookup = label[0] if label else raw
	if label:
		barcode = frappe.db.get_value(
			"Item Barcode", {"barcode": lookup}, ["parent", "uom"], as_dict=True
		)
	item = barcode.parent if barcode else lookup
	product = frappe.db.get_value("Selling Product", {"item": item, "enabled": 1}, "name")
	serial = batch = None
	if not product and not barcode and not label and profile.get("rms_scan_tracking"):
		sn = frappe.db.get_value("Serial No", raw, ["item_code", "batch_no"], as_dict=True)
		item = sn.item_code if sn else frappe.db.get_value("Batch", raw, "item")
		if item:
			serial, batch = (raw, sn.batch_no) if sn else (None, raw)
			product = frappe.db.get_value("Selling Product", {"item": item, "enabled": 1}, "name")
	if not product:
		return None
	config = details(
		product, store, brand, order_type, barcode.uom if barcode else None, batch, returning
	)
	if batch and batch not in {b["name"] for b in config.get("batches", [])}:
		frappe.throw(_("Batch {0} is unavailable at {1}.").format(batch, config["warehouse"]))
	if (
		serial
		and not frappe.utils.cint(returning)
		and not frappe.db.exists(
			"Serial No", {"name": serial, "warehouse": config["warehouse"], "status": "Active"}
		)
	):
		frappe.throw(_("Serial {0} is unavailable at {1}.").format(serial, config["warehouse"]))
	qty = 1
	if label:
		if label[1] == "P" and not config["price"]:
			frappe.throw(_("A price-encoded barcode requires a positive selling price."))
		qty = float(label[2] if label[1] == "W" else round(label[2] / Decimal(str(config["price"])), 6))
	if config.get("must_be_whole_number") and qty % 1:
		frappe.throw(_("This label encodes a fraction of a whole-number unit."))
	config["priceLabel"] = bool(label and label[1] == "P")
	return {"config": config, "qty": qty, "serial": serial, "batch": batch}


def validate_tracking(invoice):
	from erpnext.stock.doctype.serial_and_batch_bundle.serial_and_batch_bundle import (
		get_reserved_serial_nos,
	)

	batches = defaultdict(float)
	serials = set()
	for row in invoice.items:
		if not frappe.get_cached_value("Item", row.item_code, "is_stock_item"):
			continue
		qty = flt(row.qty * row.conversion_factor, 6)
		has_batch, has_serial = frappe.get_cached_value(
			"Item", row.item_code, ["has_batch_no", "has_serial_no"]
		)
		if has_batch and not row.batch_no:
			frappe.throw(_("Select a batch for {0}.").format(row.item_code))
		if has_serial:
			if not row.serial_no or row.serial_no in serials or qty != 1:
				frappe.throw(_("Scan each serial once, as one stock unit."))
			serials.add(row.serial_no)
			sn = frappe.db.get_value(
				"Serial No",
				row.serial_no,
				["item_code", "warehouse", "status", "batch_no"],
				as_dict=True,
				for_update=True,
			)
			if (
				not sn
				or sn.item_code != row.item_code
				or sn.warehouse != row.warehouse
				or sn.status != "Active"
				or (has_batch and sn.batch_no != row.batch_no)
				or row.serial_no
				in get_reserved_serial_nos(
					frappe._dict(item_code=row.item_code, warehouse=row.warehouse, ignore_voucher_nos=[])
				)
			):
				frappe.throw(_("Serial {0} is unavailable in {1}.").format(row.serial_no, row.warehouse))
		if row.batch_no:
			batches[(row.item_code, row.warehouse, row.batch_no)] += qty
	for (item, warehouse, batch), qty in sorted(batches.items()):
		frappe.db.get_value("Batch", batch, "name", for_update=True)
		available = next(
			(b["available"] for b in batch_options(item, warehouse) if b["name"] == batch), 0
		)
		if available < flt(qty, 6):
			frappe.throw(
				_("Batch {0} at {1}: available {2}, requested {3}.").format(
					batch, warehouse, available, qty
				)
			)


@frappe.whitelist()
def create_options(store, brand):
	current_session(store)
	pos.require_pos_capability("can_create_retail_items")
	for dt in ("Item", "Selling Product"):
		frappe.has_permission(dt, "create", throw=True)
	if brand not in {r["name"] for r in pos.get_brands(store)}:
		frappe.throw(_("Choose an assigned brand."), frappe.PermissionError)
	return {
		"categories": frappe.get_all(
			"Product Category",
			filters={
				"name": ["in", pos.get_menu_category_ids(brand)],
				"enabled": 1,
				"item_group": ["is", "set"],
			},
			pluck="name",
			order_by="name",
		),
		"uoms": frappe.get_all(
			"UOM", filters={"enabled": 1}, pluck="name", order_by="name", limit_page_length=0
		),
	}


@frappe.whitelist(methods=["POST"])
def create_item(store, brand, title, category, uom, rate, maintain_stock=0):
	from math import isfinite

	options = create_options(store, brand)
	title = str(title or "").strip()
	if (
		not title
		or len(title) > 140
		or category not in options["categories"]
		or uom not in options["uoms"]
	):
		frappe.throw(_("Enter a name and select an eligible category and unit."))
	try:
		value = float(rate)
	except (ValueError, TypeError):
		value = -1
	if not isfinite(value) or value < 0:
		frappe.throw(_("Enter a valid selling price."))
	doc = frappe.get_doc(
		{
			"doctype": "Selling Product",
			"title": title,
			"product_category": category,
			"uom": uom,
			"enabled": 1,
			"selling_price": value,
			"maintain_stock": frappe.utils.cint(maintain_stock),
			"allow_negative_stock": 0,
			"store_availability": [{"store": store}],
		}
	)
	warehouse = doc.get_effective_defaults(store)["warehouse"]
	doc.default_store = store if warehouse else None
	doc.default_warehouse = warehouse
	doc.insert()
	return doc.name


def scan_snapshot(products, profile, store, brand, order_type, returning):
	"""Build the scoped scanner index once, including alternate-unit and dated batch prices."""
	items = list({p["item_code"] for p in products if p["item_code"]})
	scale = {"mask": profile.get("rms_scale_mask"), "decimals": int(profile.get("rms_scale_decimals") or 0)}
	if not products:
		return {"products": [], "scale": scale}
	factors, prices, base_rates, serials = {}, {}, {}, defaultdict(list)
	if items:
		for r in frappe.get_all("UOM Conversion Detail", filters={"parenttype": "Item", "parent": ["in", items]},
			fields=["parent", "uom", "conversion_factor"]):
			factors[r.parent, r.uom] = r.conversion_factor
		lists = list({p["price_list"] for p in products if p["price_list"]})
		if lists:
			for r in frappe.db.sql("""
				select item_code, price_list, uom, batch_no, price_list_rate, valid_from, valid_upto from `tabItem Price`
				where selling=1 and item_code in %(items)s and price_list in %(lists)s
				and ifnull(customer,'')='' and ifnull(supplier,'')=''
				and (valid_from is null or valid_from<=%(date)s) and (valid_upto is null or valid_upto>=%(date)s)
				order by valid_from desc, creation desc
			""", {"items": items, "lists": lists, "date": nowdate()}, as_dict=True):
				prices.setdefault((r.item_code, r.price_list, r.uom, r.batch_no or ""), r.price_list_rate)
				if not r.batch_no and r.valid_from and not r.valid_upto:
					base_rates.setdefault((r.item_code, r.price_list, r.uom), r.price_list_rate)
		tracked = [p for p in products if p["has_serial"]]
		if tracked and profile.get("rms_scan_tracking"):
			filters = {"item_code": ["in", list({p["item_code"] for p in tracked})]}
			if not returning:
				filters.update(status="Active", warehouse=["in", list({p["warehouse"] for p in tracked if p["warehouse"]})])
			for r in frappe.get_all("Serial No", filters=filters, fields=["name", "item_code", "warehouse", "batch_no"]):
				serials[r.item_code, None if returning else r.warehouse].append([r.name, r.batch_no])
	whole_units = {}
	for p in products:
		item = p["item_code"]
		if p["has_options"] or p["has_modifiers"]:
			p["configuration"] = pos.get_product_configuration(p["name"], store, brand, order_type)
		batches = batch_options(item, p["warehouse"], returning) if p["has_batch"] else []
		p["batches"] = batches
		p["serials"] = serials.get((item, None if returning else p["warehouse"]), [])
		p["price"] = base_rates.get((item, p["price_list"], p["uom"]), p["price"])
		units = {}
		for unit in {p["uom"], *(unit for _, unit in p["barcode_units"])}:
			if not unit:
				continue
			factor = 1 if unit == p["stock_uom"] else factors.get((item, unit))
			if not factor or factor <= 0 or (unit != p["uom"] and (p["with_recipe"] or p["has_modifiers"])):
				continue
			key = (item, p["price_list"], unit)
			rate = prices.get((*key, ""))
			if rate is None and p["price"] is not None and p["factor"]:
				rate = flt(p["price"]) * flt(factor) / flt(p["factor"])
			if unit not in whole_units:
				whole_units[unit] = bool(frappe.get_cached_value("UOM", unit, "must_be_whole_number"))
			units[unit] = {"price": rate, "factor": factor,
				"whole": whole_units[unit],
				"batch_rates": {b["name"]: prices[(*key, b["name"])] for b in batches if (*key, b["name"]) in prices}}
		p["units"] = units
	return {"products": products, "scale": scale, "scan_tracking": bool(profile.get("rms_scan_tracking"))}
