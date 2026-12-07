"""Resolve retail line prices using the active customer, selling unit and transaction date."""

import frappe
from frappe import _
from frappe.utils import flt, nowdate

from erpnext.accounts.doctype.pricing_rule.pricing_rule import get_pricing_rule_for_item
from erpnext.setup.utils import get_exchange_rate
from erpnext.stock.get_item_details import get_price_list_rate_for

from rms.api.retail_register import current_session


def exchange(source, target, date):
	if source == target:
		return 1
	rate = flt(get_exchange_rate(source, target, date, "for_selling"))
	if rate <= 0:
		frappe.throw(_("Set the {0} to {1} selling exchange rate for {2}.").format(source, target, date))
	return rate


def available_selling_lists(name=None):
	filters = {"enabled": 1, "selling": 1}
	if name is not None:
		filters["name"] = name
	return frappe.get_list(
		"Price List", filters=filters, fields=["name", "currency"], order_by="name", limit_page_length=0
	)


@frappe.whitelist()
def selling_lists(store: str):
	current_session(store)
	return available_selling_lists()


def context(customer, session, date=None, price_list=None):
	if price_list and (not isinstance(price_list, str) or not available_selling_lists(price_list)):
		frappe.throw(_("Select an available selling price list."))
	profile = frappe.get_cached_doc("POS Profile", session.pos_profile)
	party = frappe.get_cached_doc("Customer", customer)
	group_list = frappe.get_cached_value("Customer Group", party.customer_group, "default_price_list")
	currency = party.default_currency or profile.currency
	base = frappe.get_cached_value("Company", profile.company, "default_currency")
	date = str(date or nowdate())
	return frappe._dict(
		customer=customer,
		company=profile.company,
		base_currency=base,
		currency=currency,
		pos_profile=session.pos_profile,
		customer_group=party.customer_group,
		territory=party.territory,
		transaction_date=date,
		price_list=price_list or party.default_price_list or group_list or profile.selling_price_list,
		conversion_rate=exchange(currency, base, date),
		ignore_pricing_rule=profile.ignore_pricing_rule,
		use_item_prices=bool(price_list or party.default_price_list or group_list),
		selected_price_list=price_list,
	)


def matches_reviewed_currency(context, currency, rate):
	if not currency and not rate and context.currency == context.base_currency:
		return True
	return currency == context.currency and flt(rate, 9) == flt(context.conversion_rate, 9)


def validate_reviewed_currency(context, currency, rate):
	if not matches_reviewed_currency(context, currency, rate):
		frappe.throw(_("The invoice currency or exchange rate changed. Review checkout again."))


def invoice_rate(context, source):
	if source == context.base_currency:
		return 1 / context.conversion_rate
	return exchange(source, context.currency, context.transaction_date)


def line_context(context, row, fallback_currency):
	item_code, qty, uom = row.item, row.qty, row.uom
	conversion_factor = row.stock_factor or 1
	args = frappe._dict(context)
	args.update(
		dict(
			item_code=item_code,
			qty=qty,
			uom=uom,
			stock_uom=frappe.get_cached_value("Item", item_code, "stock_uom"),
			conversion_factor=conversion_factor,
			batch_no=row.batch_no,
			warehouse=row.warehouse,
			transaction_type="selling",
			doctype="POS Invoice",
			parenttype="POS Invoice",
			price_list_uom_dependant=frappe.get_cached_value(
				"Price List", context.price_list, "price_not_uom_dependent"
			)
			== 0,
		)
	)
	price = get_price_list_rate_for(args, item_code) if context.use_item_prices else None
	if price is None:
		if context.selected_price_list and context.selected_price_list != row.price_list:
			frappe.throw(_("No price for {0} ({1}) in {2}.").format(item_code, uom, context.price_list))
		rate = flt(row.selling_price) * invoice_rate(context, fallback_currency)
		price_list = None
	else:
		list_currency = frappe.get_cached_value("Price List", context.price_list, "currency")
		rate = price * invoice_rate(context, list_currency)
		price_list = context.price_list
	args.update(price_list_rate=rate, rate=rate, amount=rate * qty, stock_qty=qty * conversion_factor)
	return args, price_list


def apply_line_prices(context, rows):
	inputs = []
	for row, modifiers in rows:
		currency = frappe.get_cached_value("Price List", row.price_list, "currency") or context.base_currency
		args, price_list = line_context(context, row, currency)
		row.price_list = price_list or row.price_list
		for modifier in modifiers:
			modifier.selling_price *= invoice_rate(context, currency)
		inputs.append(args)
	use_rules = not context.ignore_pricing_rule and frappe.db.exists(
		"Pricing Rule", {"disable": 0, "selling": 1}
	)
	doc = None
	if use_rules:
		total = sum(r.amount for r in inputs)
		doc = dict(
			doctype="POS Invoice",
			company=context.company,
			customer=context.customer,
			customer_group=context.customer_group,
			territory=context.territory,
			posting_date=context.transaction_date,
			pos_profile=context.pos_profile,
			currency=context.currency,
			conversion_rate=context.conversion_rate,
			selling_price_list=context.price_list,
			net_total=total,
			total=total,
			base_net_total=total * context.conversion_rate,
			total_qty=sum(r.qty for r in inputs),
			items=[
				dict(
					item_code=r.item_code,
					qty=r.qty,
					uom=r.uom,
					stock_qty=r.stock_qty,
					price_list_rate=r.rate,
					rate=r.rate,
					warehouse=r.warehouse,
					amount=r.amount,
				)
				for r in inputs
			],
		)
	for (row, _), args in zip(rows, inputs):
		rule = get_pricing_rule_for_item(args, doc=doc) if use_rules else {}
		row.selling_price = apply_rule_rate(args.rate, rule, args.item_code)
		row.applied_rules = frappe.parse_json(rule.get("pricing_rules") or "[]")


def apply_rule_rate(rate, rule, item_code):
	list_rate = rule.get("price_list_rate", rate)
	if rule.get("margin_type") == "Percentage":
		list_rate *= 1 + flt(rule.margin_rate_or_amount) / 100
	elif rule.get("margin_type") == "Amount":
		list_rate += flt(rule.margin_rate_or_amount)
	rate = flt(list_rate) - flt(rule.get("discount_amount"))
	if not rule.get("discount_amount") and rule.get("discount_percentage"):
		rate *= 1 - flt(rule.discount_percentage) / 100
	if rate < 0:
		frappe.throw(_("Pricing rules yield a negative rate for {0}.").format(item_code))
	return rate


def item_maintenance_permission():
	if not frappe.db.get_value(
		"POS User", {"user": frappe.session.user, "enabled": 1}, "can_maintain_retail_prices"
	):
		frappe.throw(_("Your POS User cannot maintain retail item prices."), frappe.PermissionError)


def _maintenance_context(cart, line_key):
	from rms.api import retail_invoice

	session = current_session(cart["store"])
	item_maintenance_permission()
	index = next((i for i, line in enumerate(cart["lines"]) if line.get("key") == line_key), None)
	if index is None:
		frappe.throw(_("Select a current cart line."))
	model = retail_invoice.price(cart, session)
	row = model.items[index]
	product = frappe.get_doc("Selling Product", row.selling_product)
	source = product.resolve_price(session.store, model.order_type, model.restaurant_brand, include_source=True)
	price_list = row.price_list
	if price_list == source["price_list"]:
		if row.uom != product.uom or row.batch_no:
			frappe.throw(_("Edit batch and alternate-unit prices in the Item Price master."))
		product.check_permission("write")
		return row, product, source
	# Customer-specific or dated prices must be changed on their own master.
	filters = {"price_list": price_list, "item_code": row.item, "uom": row.uom}
	prices = frappe.get_all(
		"Item Price",
		filters=filters,
		fields=["name", "customer", "supplier", "batch_no", "valid_from", "valid_upto", "packing_unit"],
	)
	if (
		len(prices) != 1
		or prices[0].customer
		or prices[0].supplier
		or prices[0].batch_no
		or prices[0].packing_unit
		or prices[0].valid_upto
		or str(prices[0].valid_from or "") > nowdate()
	):
		frappe.throw(_("Edit this conditional price in the Item Price master."))
	doc = frappe.get_doc("Item Price", prices[0].name)
	doc.check_permission("write")
	return row, doc, source


@frappe.whitelist()
def maintenance(cart: dict, line_key):
	row, doc, source = _maintenance_context(cart, line_key)
	return dict(
		price_list=row.price_list,
		currency=frappe.get_cached_value("Price List", row.price_list, "currency"),
		rate=source["selling_price"] if doc.doctype == "Selling Product" else doc.price_list_rate,
		modified=str(doc.modified),
	)


@frappe.whitelist(methods=["POST"])
def update_rate(cart: dict, line_key, price_list, modified, rate):
	from rms.api.retail_credit import money

	value = money(rate)
	if value < 0:
		frappe.throw(_("Enter a non-negative list rate."))
	row, doc, source = _maintenance_context(cart, line_key)
	doc = frappe.get_doc(doc.doctype, doc.name, for_update=True)
	if str(doc.modified) != modified or row.price_list != price_list:
		frappe.throw(_("This list price changed. Reopen the price editor."))
	if doc.doctype == "Selling Product":
		target = next((p for p in doc.selling_prices if p.name == source.get("source_row")), doc)
		target.selling_price = float(value)
	else:
		doc.price_list_rate = float(value)
	doc.save()
	return dict(price_list=price_list, rate=float(value))
