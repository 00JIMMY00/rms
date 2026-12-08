"""Invoice-backed carts for the retail register."""

import json
from collections import defaultdict
from types import SimpleNamespace

import frappe
from frappe import _
from frappe.utils import cint, flt, nowdate

from rms import checkout_queue, retail_approval
from rms.api import pos, retail_credit, retail_inventory, retail_loyalty, retail_pricing
from rms.api.retail_register import current_session
from rms.api.retail_documents import posting_date
from rms.rms.doctype.pos_order.pos_order import SalePricing
from rms.reservation_payments import DEPOSIT_METHOD
from rms.snapshots import parse_json_rows
from rms.stock import create_material_issue
from rms.taxes import prevent_pos_item_price_autoinsert


class RetailCart(SalePricing, SimpleNamespace):
	discount_context = None
	discount_grant = None

	def check_discount_permission(self, effective_percent, grand_total):
		permissions = frappe.db.get_value("POS User", {"user": frappe.session.user, "enabled": 1},
			["can_apply_manual_discount", "max_manual_discount_percent"], as_dict=True)
		if not permissions or not permissions.can_apply_manual_discount or effective_percent > flt(permissions.max_manual_discount_percent):
			self.discount_before = grand_total

	def resolve_retail_unit(self, row, product, price):
		uom = row.requested_uom or product.uom
		row.stock_factor, row.selling_price = retail_inventory.unit_price(product,uom,row.batch_no,price,self.pricing_context.transaction_date)
		row.uom = uom
		if row.serial_no or row.batch_no:
			has_serial,has_batch = frappe.get_cached_value("Item",product.item,["has_serial_no","has_batch_no"])
			if (row.serial_no and not has_serial) or (row.batch_no and not has_batch):
				frappe.throw(_("Tracking selection does not match the item."))

	def price_resolved_rows(self, rows):
		scale_amounts = {}
		for row, _modifiers in rows:
			if row.scale_price_code:
				profile = frappe.get_cached_doc("POS Profile", self.pricing_context.pos_profile)
				label = retail_inventory.parse_label(row.scale_price_code, profile.get("rms_scale_mask"), int(profile.get("rms_scale_decimals") or 0))
				if not label or label[1] != "P":
					frappe.throw(_("The scale label format changed. Rescan the item."))
				currency = frappe.get_cached_value("Price List", row.price_list, "currency")
				scale_amounts[row.name] = flt(float(label[2]) * retail_pricing.invoice_rate(self.pricing_context, currency), 2)
		retail_pricing.apply_line_prices(self.pricing_context, rows)
		for row, _modifiers in rows:
			if row.name in scale_amounts and scale_amounts[row.name] != flt(row.qty * row.selling_price, 2):
				frappe.throw(_("The price on the scale label differs from this customer's price. Enter the measured weight to use customer pricing."))

	def prepare_priced_invoice(self, invoice):
		ctx = self.pricing_context
		invoice.posting_date = ctx.transaction_date
		invoice.currency = ctx.currency
		invoice.selling_price_list = ctx.price_list
		invoice.flags.rms_selected_price_list = ctx.selected_price_list
		invoice.price_list_currency = frappe.get_cached_value("Price List", ctx.price_list, "currency")
		invoice.conversion_rate = ctx.conversion_rate
		invoice.plc_conversion_rate = retail_pricing.exchange(
			invoice.price_list_currency, ctx.base_currency, ctx.transaction_date
		)
		# The register has already applied the selected pricing rules to the quoted line rates.
		invoice.ignore_pricing_rule = 1
		for line in invoice.items:
			line.discount_amount = line.discount_percentage = line.margin_rate_or_amount = 0
			line.margin_type = ""

	def get_doc_before_save(self):
		return None


def price(cart, session, *, review=False):
	brand, kind = cart["brand"], cart["order_type"]
	if brand not in {b["name"] for b in pos.get_brands(session.store)}:
		frappe.throw(_("Choose a brand available in this store."))
	template = next(
		(r["tax_template"] for r in pos.get_order_types(session.store) if r["name"] == kind), None
	)
	if not template:
		frappe.throw(_("Select an available sale type with a tax template."))
	customer = cart.get("customer") or frappe.get_cached_value("POS Profile", session.pos_profile, "customer")
	pos._get_pos_customer(customer)
	discount = cart.get("pendingDiscount") or {}
	lines = [
		frappe._dict(
			name=str(i),
			scale_price_code=r.get("barcode") if r.get("priceLabel") else None,
			invoice_title=(r.get("invoice_title") or "").strip(),
			selling_product=r["product"],
			qty=flt(r["qty"]),
			option_parent=r.get("option_parent"),
			requested_uom=r.get("uom"),batch_no=r.get("batch"),serial_no=r.get("serial"),
			modifiers=json.dumps(r.get("modifiers") or []),
		)
		for i, r in enumerate(cart["lines"])
	]
	if any(r.invoice_title for r in lines):
		retail_pricing.item_maintenance_permission()
		if any(len(r.invoice_title) > 140 for r in lines):
			frappe.throw(_("Item names may contain up to 140 characters."))
	model = RetailCart(
		pricing_context=retail_pricing.context(
			customer, session, posting_date(cart.get("invoice_details"), session), cart.get("price_list")
		),
		store=session.store,
		restaurant_brand=brand,
		order_type=kind,
		cashier_session=session.name,
		customer=customer,
		items=lines,
		payments=[],
		flags=frappe._dict(),
		status="Draft",
		dining_table=None,
		sales_taxes_and_charges_template=template,
		discount_type=discount.get("type"),
		discount_value=discount.get("value"),
		discount_reason=discount.get("reason"),
		discount_scope=frappe.get_cached_value("Store", session.store, "manual_discount_scope")
		or "Net Total",
	)
	model.priced_invoice = model.resolve_items(return_invoice=True)
	model.subtotal = flt(model.grand_total - model.tax_total + model.discount_amount, 2)
	if hasattr(model, "discount_before"):
		payload = approval_cart_details(cart, model)
		payload.update(amount=model.discount_amount, discount_type=model.discount_type,
			discount_value=flt(model.discount_value), discount_scope=model.discount_scope,
			total_before=model.discount_before, total_after=model.grand_total,
			discount_amount=model.discount_amount, comment=model.discount_reason)
		model.discount_context = retail_approval.context(retail_approval.DISCOUNT, session,
			retail_credit.operation_id(cart.get("client_id")), payload)
		if not review:
			model.discount_grant = retail_approval.require_grant(model.discount_context, cart.get("discountApproval"))
	return model


def approval_cart_details(cart, model):
	return dict(customer=model.customer, brand=model.restaurant_brand, order_type=model.order_type,
		currency=model.pricing_context.currency, quote_hash=price_details(cart, model)["quote_hash"],
		receiptless=bool(cart.get("receiptlessReturn")), items=[dict(product=r.selling_product,
			title=r.invoice_title or frappe.get_cached_value("Selling Product", r.selling_product, "title") or r.selling_product,
			qty=r.qty, rate=flt(r.amount / r.qty), amount=r.amount, uom=r.uom,
			serial=r.serial_no, batch=r.batch_no, modifiers=parse_json_rows(r.modifiers)) for r in model.items])


@frappe.whitelist(methods=["POST"])
def review_discount(cart: dict, approval: dict | None = None):
	session = current_session(cart["store"])
	model = price(cart, session, review=True)
	if model.discount_context:
		if not approval:
			# Recover a verified approval if the previous response did not reach the register.
			name = cart.get("discountApproval") or frappe.db.get_value("Approval Challenge", {
				"action": retail_approval.DISCOUNT, "requester": frappe.session.user, "status": "Approved",
				"approval_context_hash": retail_credit.fingerprint(model.discount_context),
			}, order_by="creation desc")
			if grant := retail_approval.matching_grant(model.discount_context, name):
				return dict(approval=grant.name)
		return retail_approval.authorize(model.discount_context, approval)
	return dict(approval=None)


def configure_invoice_items(model, invoice, profile):
	mapping = frappe.db.get_value(
		"Order Type Account Mapping",
		{"parent": model.order_type, "company": profile.company},
		["income_account", "cost_of_goods_sold_account"],
		as_dict=True,
	)
	if not mapping:
		frappe.throw(_("Configure sale type accounts."))
	components = []
	idx = 0
	for line in model.items:
		for product in [line.selling_product] + [m.modifier_product for m in parse_json_rows(line.modifiers)]:
			row = invoice.items[idx]
			idx += 1
			row.item_name, row.description = frappe.get_cached_value(
				"Item", row.item_code, ["item_name", "description"]
			)
			if product == line.selling_product and line.invoice_title:
				row.item_name = row.description = line.invoice_title
			row.description = row.description or row.item_name
			row.income_account = mapping.income_account
			row.expense_account = mapping.cost_of_goods_sold_account
			recipe = [c for c in parse_json_rows(line.recipe_snapshot) if c.source_selling_product == product]
			row.rms_retail_components = frappe.as_json(recipe)
			components.extend(recipe)
	return mapping, components


def price_details(cart, model):
	context = model.pricing_context
	details = dict(
		total=model.grand_total,
		subtotal=model.subtotal,
		tax=model.tax_total,
		discount=model.discount_amount,
		currency=context.currency,
		base_currency=context.base_currency,
		conversion_rate=context.conversion_rate,
		price_list=context.price_list,
		lines=[
			dict(
				key=original.get("key"),
				rate=flt(row.amount / row.qty),
				rules=row.applied_rules,
				price_list=row.price_list,
			)
			for original, row in zip(cart["lines"], model.items)
		],
	)
	details["quote_hash"] = retail_credit.fingerprint(details)
	return details


@frappe.whitelist()
def quote(cart: dict):
	session = current_session(cart["store"])
	model = price(cart, session)
	details = price_details(cart, model)
	details["loyalty"] = retail_loyalty.offer(model.customer, frappe.get_cached_doc("POS Profile", session.pos_profile), details["conversion_rate"], model.pricing_context.transaction_date)
	return details


def _checkout_tender(model, invoice, profile, session, snapshot, rows, total, checkout, on_account, credit_due_date=None):
	if checkout and cint(on_account) and not credit_due_date:
		from erpnext.accounts.party import get_due_date

		terms_date = get_due_date(model.pricing_context.transaction_date, "Customer", model.customer, profile.company)
		credit_due_date = max(nowdate(), str(terms_date))
	if credit_due_date and model.pricing_context.currency != model.pricing_context.base_currency:
		frappe.throw(_("Use company currency for an on-account sale."))
	allowed = {r.mode_of_payment for r in session.payments} - {DEPOSIT_METHOD}
	if len({r.get("mode_of_payment") for r in rows}) != len(rows):
		frappe.throw(_("Enter one amount per payment method."))
	if any(
		r.get("mode_of_payment") not in allowed or retail_credit.money(r.get("amount")) <= 0 for r in rows
	):
		frappe.throw(_("Choose a valid session tender and amount."))
	loyalty_value = retail_loyalty.configure_sale(invoice, profile, snapshot, total, checkout)
	tender_due = float(retail_credit.money(total) - loyalty_value)
	credit = (
		retail_credit.validate_credit_sale(model, rows, tender_due, credit_due_date)
		if checkout and credit_due_date
		else 0
	)
	change = 0
	if checkout:
		retail_inventory.validate_tracking(invoice)
		_received, change = pos.validate_payment_change(rows, tender_due - credit)
		if sum(
			retail_credit.money(r["amount"])
			for r in rows
			if frappe.get_cached_value("Mode of Payment", r["mode_of_payment"], "type") != "Cash"
		) > retail_credit.money(tender_due):
			frappe.throw(_("Only cash can fund change."))
	return credit, credit_due_date, change


@frappe.whitelist(methods=["POST"])
def prepare_checkout_receipt(cart: dict, payment_method=None, expected_quote=None, expected_total=None,
		payments=None, on_account=False, automatic=False, parallel=False):
	"""Prepare a slip and optionally queue the invoice in the same transaction."""
	from rms import receipt_format
	from rms.api import thermal_print
	from rms.pos_rounding import apply_pos_brand_rounding

	session = current_session(cart["store"])
	config = thermal_print.settings(session.pos_profile)
	if not cint(automatic):
		pos.require_pos_action("can_reprint_receipts")
	if cart.get("receiptlessReturn") or not cart.get("lines"):
		frappe.throw(_("Choose a sale with at least one item."))
	if payments is None and (payment_method == DEPOSIT_METHOD or payment_method not in {row.mode_of_payment for row in session.payments}):
		frappe.throw(_("Choose a valid session tender."))
	cart_key = retail_credit.operation_id(cart.get("client_id"))
	# Serialize duplicate requests from this shift before looking up the saved slip.
	if frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("Open the cashier session."))
	parallel = bool(cint(parallel))
	request = checkout_queue.get_request(cart_key, for_update=True) if parallel or config.local_usb else None
	if request:
		if request.request_id != session.name or request.owner != frappe.session.user:
			frappe.throw(_("This cart is unavailable."), frappe.PermissionError)
		if parallel and request.status == "Queued":
			if not _matches_receipt_request(
				json.loads(request.data), cart, payments, payment_method, on_account, expected_total, expected_quote
			):
				frappe.throw(_("This sale is already queued with different details. Wait for the original checkout and review its invoice."))
			return dict(checkout=checkout_queue.result(request))
		if config.local_usb and request.status == "Queued":
			frappe.throw(_("This invoice is already queued for saving. Resume checkout to check its status."))
	completed = request and parallel and request.status == "Completed"
	parallel = parallel and not config.local_usb
	if not completed and cint(automatic) and (not config.rms_auto_receipt or not config.rms_receipt_printer):
		frappe.throw(_("Receipt settings changed. Reload the register."))
	prior = frappe.db.get_value("POS Invoice", {"rms_retail_key": cart_key},
		["name", "rms_retail_session", "docstatus", "modified"],
		as_dict=True, for_update=True)
	if prior:
		if prior.rms_retail_session != session.name or prior.docstatus == 2:
			frappe.throw(_("This cart is unavailable."))
		invoice = frappe.get_doc("POS Invoice", prior.name)
		scope(invoice)
		if prior.docstatus == 1:
			snapshot = json.loads(invoice.rms_retail_cart)
			if not _matches_receipt_request(
				_posted_checkout(invoice, snapshot), cart, payments, payment_method, on_account, expected_total, expected_quote
			):
				_saved_checkout_conflict(invoice)
			if completed:
				if json.loads(request.output)["pos_invoice"] != invoice.name:
					frappe.throw(_("This cart is unavailable."))
				return dict(checkout=checkout_queue.result(request))
			return _saved_receipt_result(snapshot, invoice.rounded_total, payment_method)
		if cart.get("name") != prior.name or cart.get("modified") != str(prior.modified):
			frappe.throw(_("This cart changed. Resume it from the cart list."))
	elif cart.get("name"):
		frappe.throw(_("The saved invoice could not be found."))
	if completed:
		frappe.throw(_("The saved invoice could not be found."))

	if config.local_usb and request and request.status == "Failed":
		previous_status = frappe.db.get_value(thermal_print.JOB, request.reference_docname, "status")
		if previous_status not in ("Failed", "Cancelled"):
			frappe.throw(_("Check the earlier network receipt in Print Dispatch Queue, then save without printing."))

	model = price(cart, session)
	invoice = model.priced_invoice
	quote = price_details(cart, model)
	apply_pos_brand_rounding(invoice, frappe.get_cached_value("Restaurant Brand", model.restaurant_brand,
		"pos_rounding_method") or "Nearest")
	due = invoice.rounded_total
	if (expected_quote and expected_quote != quote["quote_hash"]) or (
		expected_total is not None and retail_credit.money(expected_total) != retail_credit.money(due)
	):
		frappe.throw(_("The cart pricing changed. Review checkout again."))
	# Print formats read doc.name as the invoice number. A new checkout has no number yet.
	invoice.name = prior.name if prior else ""
	invoice.pos_profile = session.pos_profile
	profile = frappe.get_cached_doc("POS Profile", session.pos_profile)
	configure_invoice_items(model, invoice, profile)
	rows = _receipt_payment_rows(payments, payment_method, due)
	credit, due_date, change = _checkout_tender(model, invoice, profile, session, cart, rows, due, True, on_account)
	invoice.set("payments", [])
	for row in rows:
		amount = flt(row["amount"])
		invoice.append("payments", dict(mode_of_payment=row["mode_of_payment"], amount=amount,
			base_amount=flt(amount * invoice.conversion_rate, 2)))
	invoice.paid_amount = sum(row.amount for row in invoice.payments)
	invoice.base_paid_amount = sum(row.base_amount for row in invoice.payments)
	invoice.outstanding_amount = credit
	invoice.change_amount = change
	invoice.base_change_amount = flt(change * invoice.conversion_rate, 2)
	invoice.due_date = due_date or invoice.posting_date
	invoice.remarks = cart.get("order_notes")
	if cart.get("invoice_details"):
		from rms.api.retail_documents import apply_invoice_details
		apply_invoice_details(invoice, cart["invoice_details"], session)
	receipt_fields = ("customer", "brand", "order_type", "lines", "order_notes", "invoice_details",
		"loyalty_points", "loyalty_program", "loyalty_value")
	identifier = thermal_print.key("checkout-slip", session.name, cart_key, quote["quote_hash"],
		retail_credit.fingerprint({key: cart.get(key) for key in receipt_fields}), rows, due)
	device = config.rms_receipt_printer
	result = dict(quote=quote, due=due, token=identifier)
	if config.local_usb:
		from rms.local_print import invoice_slip

		return dict(result, local_receipt=invoice_slip(
			invoice, session, checkout_token=identifier, checkout_reference=fast_checkout_reference(cart_key),
		))
	if device:
		if parallel and checkout_queue.QUEUE not in frappe.conf.get("workers", {}):
			frappe.throw(_("The checkout worker queue is unavailable. Contact your POS administrator."))
		existing = frappe.db.get_value(thermal_print.JOB, {"idempotency_key": identifier}, "name", for_update=True)
		if existing:
			job = frappe.get_doc(thermal_print.JOB, existing)
			if not parallel and job.status in ("Failed", "Cancelled"):
				job.retry()
		else:
			slip = receipt_format.snapshot(invoice, session.store, session.user, checkout_preview=True)
			job = thermal_print._new(None, None, session, device, identifier, slip, checkout_cart_key=cart_key)
		if parallel:
			request = checkout_queue.stage(cart_key, session, job.name, dict(
				cart=cart, payments=rows, on_account=on_account, expected_total=due,
				expected_quote=quote["quote_hash"], expected_currency=quote["currency"],
				expected_rate=quote["conversion_rate"], print_receipt=False,
			), previous=request)
			return dict(checkout=checkout_queue.result(request))
		return dict(result, job=thermal_print.job_status(job))
	slip = receipt_format.snapshot(invoice, session.store, session.user, checkout_preview=True)
	return dict(result, html=f'<meta charset="utf-8"><style>{slip["css"]}</style><div class="print-format">{slip["html"]}</div>')


def fast_checkout_reference(cart_key):
	return "F4-" + cart_key.replace("-", "").upper()


def _cart_hash_fields(snapshot, loyalty):
	fields = (
		"store", "customer", *(("price_list",) if snapshot.get("price_list") else ()),
		"brand", "order_type", "order_notes", *(("invoice_details",) if snapshot.get("invoice_details") else ()),
		"pendingDiscount", *(("loyalty_points", "loyalty_value", "loyalty_program") if loyalty else ()), "lines",
	)
	values = {field: snapshot.get(field) for field in fields}
	values["lines"] = [{k: v for k, v in line.items() if k != "customFields"} for line in snapshot["lines"]]
	return values


def _saved_checkout_conflict(invoice):
	frappe.local.response["rms_existing_invoice"] = invoice.name
	methods = ", ".join(row.mode_of_payment for row in invoice.payments if row.amount)
	name = frappe.utils.escape_html(invoice.name)
	if methods:
		message = _("This sale was already saved as {0} using {1}. Review the saved invoice before continuing.").format(
			name, frappe.utils.escape_html(methods)
		)
	else:
		message = _("This sale was already saved as {0}. Review the saved invoice before continuing.").format(name)
	frappe.throw(message)


def _receipt_payment_rows(payments, payment_method, due):
	rows = frappe.parse_json(payments) if payments is not None else (
		[dict(mode_of_payment=payment_method, amount=due)] if due else [])
	if not isinstance(rows, list) or any(
		not isinstance(row, dict) or not isinstance(row.get("mode_of_payment"), str) for row in rows
	):
		frappe.throw(_("Choose valid payment rows."))
	return rows


def _posted_checkout(invoice, snapshot):
	# POS Invoice keeps the original tenders and credit at sale. Later
	# customer settlements apply to the consolidated Sales Invoice.
	if not snapshot.get("_pricing", {}).get("quote_hash"):
		_saved_checkout_conflict(invoice)
	return dict(
		cart=snapshot, payments=[row for row in invoice.payments if row.amount],
		on_account=bool(invoice.outstanding_amount), expected_total=invoice.rounded_total,
		expected_quote=snapshot["_pricing"]["quote_hash"],
	)


def _matches_receipt_request(original, cart, payments, payment_method, on_account, expected_total, expected_quote):
	def tenders(payment_rows):
		return sorted((row.get("mode_of_payment"), retail_credit.money(row.get("amount"))) for row in payment_rows)

	saved_cart = original["cart"]
	due = original["expected_total"]
	rows = _receipt_payment_rows(payments, payment_method, due)
	cart_fields = _cart_hash_fields(cart, cart.get("loyalty_points"))
	return (
		cart_fields == _cart_hash_fields(saved_cart, saved_cart.get("loyalty_points"))
		and tenders(rows) == tenders(original["payments"])
		and bool(cint(on_account)) == bool(cint(original.get("on_account")))
		and (expected_total is None or retail_credit.money(expected_total) == retail_credit.money(due))
		and (not expected_quote or expected_quote == original["expected_quote"])
	)


def _saved_receipt_result(snapshot, due, payment_method):
	quote = snapshot["_pricing"]
	result = dict(already_saved=True, quote=quote, due=due, fast_payment=bool(snapshot.get("_checkout_reference")))
	if "_checkout_reference" not in snapshot and payment_method:
		# Older USB registers could save before the asynchronous price quote arrived.
		base = [_cart_hash_fields(snapshot, snapshot.get("loyalty_points")), {"fast_payment_method": payment_method}, None]
		if retail_credit.fingerprint([*base, flt(None)]) == snapshot.get("_request_hash"):
			result.update(fast_payment=True, unquoted=True)
		elif retail_credit.fingerprint([*base, flt(due), quote["currency"], flt(quote["conversion_rate"]),
			quote["quote_hash"]]) == snapshot.get("_request_hash"):
			result["fast_payment"] = True
	return result


def scope(invoice):
	if not invoice.rms_retail_session:
		frappe.throw(_("Choose a retail invoice."))
	session = frappe.get_doc("Cashier Session", invoice.rms_retail_session)
	pos.assert_store_access(session.store)
	pos.require_pos_scope("brand", invoice.rms_retail_brand)
	pos.require_pos_scope("order_type", invoice.rms_retail_type)
	return session


def own_draft(name):
	invoice = frappe.get_doc("POS Invoice", name, for_update=True)
	session = scope(invoice)
	if current_session(session.store).name != session.name or invoice.docstatus:
		frappe.throw(_("This cart is no longer open in your session."))
	return invoice


@frappe.whitelist()
def held(session_name):
	session = frappe.get_doc("Cashier Session", session_name)
	if current_session(session.store).name != session.name:
		frappe.throw(_("Choose your open session."))
	return [
		dict(name=r.name, status="Draft")
		for r in frappe.get_all(
			"POS Invoice",
			filters={"docstatus": 0, "rms_retail_session": session.name},
			fields=["name", "rms_retail_brand", "rms_retail_type"],
		)
		if pos.is_pos_scope_allowed("brand", r.rms_retail_brand)
		and pos.is_pos_scope_allowed("order_type", r.rms_retail_type)
	]


@frappe.whitelist()
def load(name):
	doc = own_draft(name)
	cart = json.loads(doc.rms_retail_cart)
	cart.pop("_request_hash", None)
	cart.pop("_pricing", None)
	try:
		retail_inventory.validate_tracking(doc)
	except frappe.ValidationError as exc:
		cart["stock_warning"] = str(exc)
	return dict(
		cart,
		name=name,
		modified=str(doc.modified),
		status="Draft",
		grand_total=doc.grand_total,
		subtotal=flt(doc.grand_total - doc.total_taxes_and_charges + flt(doc.discount_amount), 2),
		tax_total=doc.total_taxes_and_charges,
	)


@frappe.whitelist(methods=["POST"])
def discard(name, modified):
	pos.require_pos_action("can_cancel_orders")
	session = frappe.db.get_value("POS Invoice", name, "rms_retail_session")
	if session:
		frappe.db.get_value("Cashier Session", session, "status", for_update=True)
	doc = own_draft(name)
	if doc.rms_retail_key:
		checkout_queue.require_idle(doc.rms_retail_key)
	if str(doc.modified) != modified:
		frappe.throw(_("Reload this cart before discarding it."))
	frappe.delete_doc("POS Invoice", name, ignore_permissions=True)


@frappe.whitelist(methods=["POST"])
def save(
	cart: dict,
	payments=None,
	credit_due_date=None,
	expected_total=None,
	expected_currency=None,
	expected_rate=None,
	expected_quote=None,
	on_account=False,
	print_receipt=None,
	fast_payment_method: str | None = None,
):
	if cart.get("receiptlessReturn"):
		frappe.throw(_("Use return checkout for this cart."))
	fast_checkout = fast_payment_method is not None
	if fast_checkout and (payments is not None or cint(on_account) or credit_due_date):
		frappe.throw(_("Fast checkout uses a single session tender."))
	checkout = payments is not None or fast_checkout
	session = current_session(cart["store"])
	if fast_checkout and fast_payment_method not in {
		row.mode_of_payment for row in session.payments if row.mode_of_payment != DEPOSIT_METHOD
	}:
		frappe.throw(_("Choose a valid session tender."))
	print_requested = checkout and bool(cint(print_receipt))
	if print_requested:
		pos.require_pos_action("can_reprint_receipts")
	if frappe.db.get_value("Cashier Session", session.name, "status", for_update=True) != "Open":
		frappe.throw(_("Open the cashier session."))
	key = retail_credit.operation_id(cart.get("client_id"))
	checkout_queue.require_idle(key)
	rows = frappe.parse_json(payments or "[]")
	if not isinstance(rows, list) or any(not isinstance(r, dict) for r in rows):
		frappe.throw(_("Choose valid payment rows."))
	snapshot = dict(
		cart, lines=[{k: v for k, v in line.items() if k != "customFields"} for line in cart["lines"]]
	)
	if not checkout:
		for field in ("loyalty_points", "loyalty_value", "loyalty_program"):
			snapshot.pop(field, None)
	request_hash = retail_credit.fingerprint(
		[
			_cart_hash_fields(snapshot, cart.get("loyalty_points")),
			{"fast_payment_method": fast_payment_method} if fast_checkout else rows if checkout else None,
			credit_due_date or ("automatic" if cint(on_account) else None),
			flt(expected_total) if checkout else None,
			*(
				[expected_currency, flt(expected_rate), expected_quote]
				if expected_currency or expected_rate or expected_quote
				else []
			),
		]
	)
	if checkout:
		snapshot["_checkout_reference"] = fast_checkout_reference(key) if fast_checkout else None
	snapshot["_request_hash"] = request_hash
	prior = frappe.db.get_value(
		"POS Invoice",
		{"rms_retail_key": key},
		["name", "docstatus", "rms_retail_session", "modified", "rms_retail_cart"],
		as_dict=True,
		for_update=True,
	)
	if prior:
		if prior.rms_retail_session != session.name or prior.docstatus == 2:
			frappe.throw(_("This cart is unavailable."))
		saved_cart = json.loads(prior.rms_retail_cart or "{}")
		same_request = saved_cart.get("_request_hash") == request_hash
		if same_request and not checkout and prior.docstatus == 0:
			return load(prior.name)
		if prior.docstatus == 1 and checkout:
			invoice = frappe.get_doc("POS Invoice", prior.name)
			scope(invoice)
			if not same_request:
				# Equivalent tender rows can arrive in a different order or JSON
				# number format, or from a different checkout shortcut.
				original = _posted_checkout(invoice, saved_cart)
				pricing = frappe._dict(saved_cart["_pricing"])
				if (
					(expected_total is None and not fast_checkout)
					or (credit_due_date and str(credit_due_date) != str(invoice.due_date))
					or not retail_pricing.matches_reviewed_currency(pricing, expected_currency, expected_rate)
					or not _matches_receipt_request(
						original, cart, payments, fast_payment_method,
						bool(credit_due_date) or cint(on_account), expected_total, expected_quote,
					)
				):
					_saved_checkout_conflict(invoice)
			return _checkout_result(invoice, session, print_requested=print_requested, auto_print=False, local_receipt=not fast_checkout or print_requested)
		if prior.docstatus or cart.get("name") != prior.name or str(prior.modified) != cart.get("modified"):
			frappe.throw(_("This cart changed. Resume it from the cart list."))
	elif cart.get("name"):
		frappe.throw(_("The saved invoice could not be found."))
	model = price(cart, session)
	profile = frappe.get_doc("POS Profile", session.pos_profile)
	invoice = model.priced_invoice
	rule = (
		frappe.get_cached_value("Restaurant Brand", model.restaurant_brand, "pos_rounding_method")
		or "Nearest"
	)
	from rms.pos_rounding import allow_retail_stock_sale, round_pos_payable

	total = flt(round_pos_payable(invoice.grand_total, rule), 2)
	if checkout and (
		(expected_total is None and not fast_checkout)
		or (expected_total is not None and retail_credit.money(expected_total) != retail_credit.money(total))
	):
		frappe.throw(_("The price changed. Reopen checkout."))
	snapshot["_pricing"] = price_details(cart, model)
	if checkout and expected_quote and snapshot["_pricing"]["quote_hash"] != expected_quote:
		frappe.throw(_("The cart pricing changed. Review checkout again."))
	if checkout:
		retail_pricing.validate_reviewed_currency(model.pricing_context, expected_currency, expected_rate)
	if fast_checkout and total > 0:
		rows = [dict(mode_of_payment=fast_payment_method, amount=total)]
	credit, credit_due_date, _change = _checkout_tender(model, invoice, profile, session, snapshot, rows, total,
		checkout, on_account, credit_due_date)
	mapping, components = configure_invoice_items(model, invoice, profile)
	if prior:
		doc = own_draft(prior.name)
		for field in (
			"customer",
			"customer_name",
			"loyalty_program",
			"loyalty_points",
			"loyalty_amount",
			"redeem_loyalty_points",
			"loyalty_redemption_account",
			"loyalty_redemption_cost_center",
			"debit_to",
			"party_account_currency",
			"currency",
			"conversion_rate",
			"price_list_currency",
			"plc_conversion_rate",
			"selling_price_list",
			"ignore_pricing_rule",
			"taxes_and_charges",
			"apply_discount_on",
			"discount_amount",
			"additional_discount_percentage",
			"items",
			"taxes",
		):
			value = invoice.get(field)
			doc.set(
				field, [dict(r.as_dict(), name=None) for r in value] if isinstance(value, list) else value
			)
		invoice = doc
	invoice.update(
		dict(
			rms_retail_session=session.name,
			rms_retail_key=key,
			rms_retail_cart=frappe.as_json(snapshot),
			rms_retail_brand=model.restaurant_brand,
			rms_retail_type=model.order_type,
			remarks=cart.get("order_notes"),
			due_date=credit_due_date or nowdate(),
			outstanding_amount=credit,
			posting_date=model.pricing_context.transaction_date,
			account_for_change_amount=profile.account_for_change_amount,
		)
	)
	if cart.get("invoice_details") or (prior and json.loads(prior.rms_retail_cart or "{}").get("invoice_details")):
		from rms.api.retail_documents import apply_invoice_details
		apply_invoice_details(invoice, cart.get("invoice_details"), session)
	from erpnext.accounts.doctype.sales_invoice.sales_invoice import get_bank_cash_account

	invoice.set("payments", [])
	for r in rows or [dict(mode_of_payment=profile.payments[0].mode_of_payment, amount=0)]:
		method = r["mode_of_payment"]
		invoice.append(
			"payments",
			dict(
				mode_of_payment=method,
				amount=flt(r["amount"]),
				type=frappe.get_cached_value("Mode of Payment", method, "type"),
				account=get_bank_cash_account(method, invoice.company).get("account"),
			),
		)
	invoice.flags.rms_pos_rounding_method = rule
	invoice.flags.rms_selected_price_list = model.pricing_context.selected_price_list
	invoice.flags.rms_loyalty_validated = True
	allow_retail_stock_sale(invoice)
	actor = frappe.session.user
	try:
		frappe.set_user("Administrator")
		with (
			pos.allow_rms_cashier_session_pos_invoice(invoice, session, actor),
			prevent_pos_item_price_autoinsert(invoice),
		):
			invoice.flags.ignore_permissions = True
			invoice.save(ignore_permissions=True)
			invoice.owner = actor
			frappe.db.set_value("POS Invoice", invoice.name, "owner", actor, update_modified=False)
			if checkout:
				if flt(invoice.rounded_total, 2) != total:
					frappe.throw(_("Invoice payable changed."))
				invoice.submit()
				create_material_issue(
					profile.company, components, mapping.cost_of_goods_sold_account, invoice.name, retail_sale=True
				)
				if credit or invoice.currency != model.pricing_context.base_currency or any(
					row.batch_no or row.serial_no for row in invoice.items
				):
					sale = retail_credit.post_individual_invoice(invoice)
					if flt(sale.outstanding_amount, 2) != credit or (
						credit and str(sale.due_date) != credit_due_date
					):
						frappe.throw(_("Posted credit differs from checkout."))
	finally:
		frappe.set_user(actor)
	if checkout and model.discount_grant:
		retail_approval.consume(model.discount_grant, invoice.name)
	if checkout:
		return _checkout_result(invoice, session, print_requested, auto_print=print_receipt is None, local_receipt=not fast_checkout or print_requested)
	return dict(
		cart,
		name=invoice.name,
		status="Draft",
		modified=str(invoice.modified),
		grand_total=model.grand_total,
		subtotal=model.subtotal,
		tax_total=model.tax_total,
	)


def _checkout_result(invoice, session, print_requested, auto_print, *, local_receipt=True):
	from rms.api.thermal_print import settings
	from rms.local_print import invoice_slip

	result = dict(status="Paid", pos_invoice=invoice.name, order_name=invoice.name, print_job=None)
	config = settings(invoice.pos_profile)
	if config and config.local_usb:
		if local_receipt:
			result["local_receipt"] = invoice_slip(invoice, session)
	elif print_requested or auto_print:
		from rms.api.thermal_print import after_payment

		result["print_job"] = after_payment(invoice, session, requested=print_requested)
	return result


def history(store):
	user = frappe.session.user
	filters = {"status": ["in", ["Open", "Closing", "Closed"]], "store": store}
	if user != "Administrator" and not {"System Manager", "POS Manager"}.intersection(frappe.get_roles()):
		filters["user"] = user
	sessions = frappe.get_all("Cashier Session", filters=filters, pluck="name")
	rows = frappe.get_all(
		"POS Invoice",
		filters={"docstatus": 1, "rms_retail_session": ["in", sessions]},
		fields=["name", "rms_retail_brand", "rms_retail_type"],
		order_by="creation desc",
		limit_page_length=100,
	)
	return [
		dict(name=r.name, pos_invoice=r.name)
		for r in rows
		if pos.is_pos_scope_allowed("brand", r.rms_retail_brand)
		and pos.is_pos_scope_allowed("order_type", r.rms_retail_type)
	]


def read_receipt(name):
	doc = frappe.get_doc("POS Invoice", name)
	session = scope(doc)
	if doc.docstatus != 1:
		frappe.throw(_("Submit the invoice before viewing its receipt."))
	current = pos.get_user_session(session.store)
	if not current or current.name != session.name:
		pos.require_pos_action("can_view_sales_history")
		if session.user != frappe.session.user and not {"System Manager", "POS Manager"}.intersection(
			frappe.get_roles()
		):
			frappe.throw(_("Receipt outside your sales history."), frappe.PermissionError)
	return doc, session


def tenders(session):
	if not session:
		return []
	rows = []
	docs = frappe.get_all(
		"POS Invoice",
		filters={"rms_retail_session": session, "docstatus": 1},
		fields=[
			"name",
			"is_return",
			"customer",
			"creation",
			"base_change_amount",
			"rms_retail_brand",
			"rms_retail_type",
		],
	)
	if not docs:
		return []
	by_invoice = defaultdict(list)
	for payment in frappe.get_all(
		"Sales Invoice Payment",
		filters={"parenttype": "POS Invoice", "parent": ["in", [d.name for d in docs]]},
		fields=["parent", "mode_of_payment", "base_amount as amount", "type"],
		order_by="idx",
	):
		by_invoice[payment.parent].append(payment)
	for doc in docs:
		payments = by_invoice[doc.name]
		if doc.is_return:
			net_payments = [p for p in payments if p.amount < 0]
		else:
			net_payments = pos.allocate_change_to_order_payments(
				payments, doc.base_change_amount, {p.mode_of_payment for p in payments if p.type == "Cash"}
			)
		for p in net_payments:
			rows.append(
				frappe._dict(
					**p,
					invoice=doc.name,
					customer=doc.customer,
					date=doc.creation,
					brand=doc.rms_retail_brand,
					order_type=doc.rms_retail_type,
				)
			)
	return rows


def shift_refund_payments(return_names):
	"""Refunds recorded against source receipts, expressed in drawer (company) currency."""
	if not return_names:
		return []
	rates = dict(
		frappe.db.sql(
			"""select r.name, i.conversion_rate from `tabPOS Return` r
			join `tabPOS Invoice` i on i.name = r.return_pos_invoice where r.name in %s""",
			(return_names,),
		)
	)
	rows = frappe.get_all(
		"POS Return Payment",
		filters={"parenttype": "POS Return", "parent": ["in", return_names]},
		fields=["parent", "mode_of_payment", "amount"],
	)
	for row in rows:
		row.amount = flt(row.amount * (rates.get(row.parent) or 1), 2)
	return rows
