import math

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt

from rms.streaming_replica import upstream, validate as validate_replica

from rms.recipe import get_recipe_components
from rms.rms.doctype.selling_product_modifier_group.selling_product_modifier_group import (
	allows_multiple_selections,
	get_maximum_selections,
	get_minimum_selections,
)
from rms.snapshots import parse_json_rows, serialize_json_rows
from rms.taxes import apply_order_discount, apply_order_tax_template, prevent_pos_item_price_autoinsert
from rms.utils import get_business_date


def get_active_order_item_qty(qty, cancelled_qty=0):
	return max(flt(qty) - flt(cancelled_qty), 0)


def calculate_order_item_amount(qty, selling_price, modifiers, cancelled_qty=0):
	active_qty = get_active_order_item_qty(qty, cancelled_qty)
	return active_qty * flt(selling_price) + sum(
		active_qty * flt(modifier.qty) * flt(modifier.selling_price) for modifier in modifiers
	)


def validate_modifier_group_selection(modifiers, single_selection_groups, minimum_selections=None, maximum_selections=None):
	"""Enforce single-choice groups and minimum/maximum distinct choices."""
	selected_single_groups = set()
	for modifier in modifiers:
		group = modifier.get("modifier_group")
		if group in single_selection_groups and group in selected_single_groups:
			frappe.throw(_("Choose only one option from Modifier Group {0}.").format(group))
		selected_single_groups.add(group)
	for group, minimum in (minimum_selections or {}).items():
		selected = {row.get("modifier_product") for row in modifiers
			if row.get("modifier_group") == group and row.get("modifier_product")}
		if len(selected) < minimum:
			frappe.throw(_("Choose at least {0} option(s) from Modifier Group {1}.").format(minimum, frappe.utils.escape_html(group)))

	for group, maximum in (maximum_selections or {}).items():
		selected = {row.get("modifier_product") for row in modifiers
			if row.get("modifier_group") == group and row.get("modifier_product")}
		if maximum and len(selected) > maximum:
			frappe.throw(_("Choose at most {0} option(s) from Modifier Group {1}.").format(maximum, frappe.utils.escape_html(group)))


def modifier_choices_unchanged(previous_row, row, modifiers):
	"""Keep saved choices valid when a group becomes required later."""
	if not previous_row or previous_row.selling_product != row.selling_product:
		return False
	def choices(rows):
		return {(entry.get("modifier_group"), entry.get("modifier_product")) for entry in rows}
	return choices(parse_json_rows(previous_row.modifiers)) == choices(modifiers)


def option_tree_contains(parent_name, product_name, visited=None):
	if parent_name == product_name:
		return True
	visited = visited or set()
	if parent_name in visited:
		return False
	visited.add(parent_name)
	children = frappe.get_all("Selling Product Option", filters={"parent": parent_name, "parenttype": "Selling Product"}, pluck="option_product")
	return any(option_tree_contains(child, product_name, visited) for child in children)


def calculate_discount_amount(subtotal, tax_total, discount_type, discount_value, discount_scope, grand_total=None):
	base = flt(subtotal) if discount_scope == "Net Total" else flt(grand_total if grand_total is not None else flt(subtotal) + flt(tax_total))
	if discount_type == "Percentage":
		amount = base * flt(discount_value) / 100
	else:
		amount = flt(discount_value)
	return flt(min(max(amount, 0), max(base, 0)), 2)


def brand_menu_categories(brand):
	categories = set()
	menus = frappe.get_all(
		"Brand Menu Assignment",
		filters={"parent": brand, "parenttype": "Restaurant Brand"},
		pluck="store_menu",
	)
	for menu in menus:
		if not frappe.db.get_value("Store Menu", menu, "enabled"):
			continue
		root_categories = frappe.get_all(
			"Store Menu Category",
			filters={"parent": menu, "parenttype": "Store Menu"},
			pluck="product_category",
		)
		for root in root_categories:
			bounds = frappe.db.get_value("Product Category", root, ["lft", "rgt"], as_dict=True)
			if not bounds:
				continue
			for child in frappe.get_all(
				"Product Category",
				filters={"lft": [">=", bounds.lft], "rgt": ["<=", bounds.rgt], "enabled": 1},
				pluck="name",
			):
				categories.add(child)
	return categories


class SalePricing:
	def price_resolved_rows(self, rows):
		"""Extension point for invoice-specific customer and currency pricing."""

	def resolve_items(self, rows=None, *, return_invoice=False):
		if not self.items:
			frappe.throw(_("Add at least one product before confirming an order."))

		allowed_payment_methods = set(
			frappe.get_all(
				"POS Payment Method",
				filters={"parent": frappe.db.get_value("Cashier Session", self.cashier_session, "pos_profile"), "parenttype": "POS Profile"},
				pluck="mode_of_payment",
			)
		)
		rows = list(rows) if rows is not None else list(self.items)
		previous = self.get_doc_before_save()
		previous_rows = {row.name: row for row in previous.items} if previous else {}
		modifier_group_settings = {}
		row_ids = {row.name for row in rows}
		subtotal = sum(flt(row.amount) for row in self.items if row.name not in row_ids)
		resolved_rows = []
		for row in rows:
			product = frappe.get_doc("Selling Product", row.selling_product)
			if not product.enabled or product.has_options:
				frappe.throw(_("Choose an enabled sellable product, not an Options parent."))
			if row.option_parent:
				parent = frappe.get_doc("Selling Product", row.option_parent)
				if not parent.has_options or not option_tree_contains(parent.name, row.selling_product):
					frappe.throw(_("Selected option product does not belong to the Option Parent."))
			if product.product_category not in self.get_brand_menu_categories():
				frappe.throw(_("Product {0} is not available on a Menu for this Brand.").format(product.title))
			if not row.qty or not math.isfinite(row.qty) or row.qty <= 0:
				frappe.throw(_("Product quantities must be greater than zero."))

			blocked_store_rows = [item for item in product.store_availability if item.store == self.store]
			if product.store_availability and not blocked_store_rows:
				frappe.throw(_("Product {0} is not enabled for this Store.").format(product.title))
			if any(
				item.store == self.store and item.order_type == self.order_type
				for item in product.store_order_type_exclusions
			):
				frappe.throw(_("Product {0} is disabled for this Order Type.").format(product.title))

			pricing = getattr(self, "pricing_context", None)
			price = product.resolve_price(self.store, self.order_type, self.restaurant_brand,
				**({"date": pricing.transaction_date} if pricing else {}))
			row.item = product.item
			row.selling_price = price["selling_price"]
			row.price_list = price["price_list"]
			row.uom = product.uom
			if hasattr(self, "resolve_retail_unit"):
				self.resolve_retail_unit(row, product, price)
			if row.qty % 1 and frappe.get_cached_value("UOM", row.uom, "must_be_whole_number"):
				frappe.throw(_("Unit {0} does not allow fractional quantities.").format(row.uom))
			defaults = product.get_effective_defaults(self.store)
			row.warehouse = defaults["warehouse"]
			if product.with_recipe and not row.warehouse:
				frappe.throw(_("Set a Warehouse default before selling a product with a Recipe."))
			self.build_recipe_snapshot(row, product, defaults["warehouse"])

			modifier_rows = []
			seen_modifiers = set()
			modifiers = parse_json_rows(row.modifiers)
			for group in product.modifier_groups:
				if group.modifier_group not in modifier_group_settings:
					modifier_group_settings[group.modifier_group] = frappe.db.get_value(
						"Modifier Group", group.modifier_group,
						["allow_multiple_selections", "min_selections", "max_selections", "enabled"], as_dict=True,
					) or frappe._dict()
			single_selection_groups = {
				group.modifier_group for group in product.modifier_groups
				if not allows_multiple_selections(modifier_group_settings[group.modifier_group], group)
			}
			minimum_selections = {
				group.modifier_group: get_minimum_selections(group, modifier_group_settings[group.modifier_group].min_selections)
				for group in product.modifier_groups
				if modifier_group_settings[group.modifier_group].enabled
			}
			maximum_selections = {
				group.modifier_group: get_maximum_selections(modifier_group_settings[group.modifier_group], group)
				for group in product.modifier_groups
				if modifier_group_settings[group.modifier_group].enabled
			}
			if modifier_choices_unchanged(previous_rows.get(row.name), row, modifiers):
				minimum_selections = {}
				maximum_selections = {}
			validate_modifier_group_selection(modifiers, single_selection_groups, minimum_selections, maximum_selections)
			for modifier_row in modifiers:
				key = (modifier_row.modifier_group, modifier_row.modifier_product)
				if key in seen_modifiers:
					frappe.throw(_("A modifier can only be selected once per Modifier Group."))
				seen_modifiers.add(key)
				if modifier_row.modifier_group not in {
					item.modifier_group for item in product.modifier_groups
				}:
					frappe.throw(_("Modifier Group is not configured for this product."))
				if not modifier_group_settings[modifier_row.modifier_group].enabled:
					frappe.throw(_("The selected Modifier Group is disabled."))
				option = next(
					(
						item
						for item in product.modifier_options
						if item.modifier_group == modifier_row.modifier_group
						and item.modifier_product == modifier_row.modifier_product
					),
					None,
				)
				if not option:
					frappe.throw(_("The selected modifier is not configured for this product."))
				modifier_product = frappe.get_doc("Selling Product", modifier_row.modifier_product)
				if not modifier_product.enabled or not modifier_product.is_modifier:
					frappe.throw(_("Modifier must be an enabled product marked Is Modifier."))
				modifier_availability = [entry for entry in modifier_product.store_availability if entry.store == self.store]
				if modifier_product.store_availability and not modifier_availability:
					frappe.throw(_("Modifier {0} is not enabled for this Store.").format(modifier_product.title))
				if any(
					entry.store == self.store and entry.order_type == self.order_type
					for entry in modifier_product.store_order_type_exclusions
				):
					frappe.throw(_("Modifier {0} is disabled for this Order Type.").format(modifier_product.title))
				modifier_row.qty = flt(modifier_row.qty or 1)
				if not math.isfinite(modifier_row.qty) or modifier_row.qty <= 0:
					frappe.throw(_("Modifier quantities must be greater than zero."))
				modifier_row.selling_price = option.selling_price or 0
				modifier_row.item = modifier_product.item
				modifier_defaults = modifier_product.get_effective_defaults(self.store)
				modifier_row.warehouse = modifier_defaults["warehouse"]
				if modifier_product.with_recipe:
					if not modifier_row.warehouse:
						frappe.throw(_("Set a Warehouse default before using recipe Modifier {0}.").format(modifier_product.title))
					self.append_modifier_recipe(row, modifier_product, modifier_row.qty, modifier_row.warehouse)
				elif modifier_product.maintain_stock and not modifier_row.warehouse:
					frappe.throw(_("Set a Warehouse default before using stock Modifier {0}.").format(modifier_product.title))
				modifier_rows.append(modifier_row)
			resolved_rows.append((row, modifier_rows))

		self.price_resolved_rows(resolved_rows)
		for row, modifier_rows in resolved_rows:
			row.modifiers = serialize_json_rows(modifier_rows)

			row.amount = calculate_order_item_amount(row.qty, row.selling_price, modifier_rows)
			subtotal += row.amount

		for payment in self.payments:
			if payment.mode_of_payment not in allowed_payment_methods:
				frappe.throw(_("Payment Method {0} is not enabled on this POS Profile.").format(payment.mode_of_payment))

		self.subtotal = subtotal
		# Retail checkout can use the final priced document directly. Only a discount
		# needs a separate pre-discount tax base for validation and allocation.
		if return_invoice and not flt(self.discount_value):
			self.discount_amount = 0
		else:
			normal_tax_total, normal_grand_total = self.calculate_tax_preview()
			# Included taxes are already in the selling rate. A Net Total discount
			# and its approval threshold must use the ERP pre-tax amount.
			subtotal = flt(normal_grand_total - normal_tax_total, 6)
			self.validate_discount(subtotal, normal_tax_total, normal_grand_total)
			self.discount_amount = calculate_discount_amount(
				subtotal, normal_tax_total, self.discount_type or "Percentage", self.discount_value or 0,
				self.discount_scope or "Net Total", normal_grand_total,
			)
		if return_invoice:
			invoice = self.calculate_tax_preview(apply_discount=True, return_invoice=True)
			self.tax_total, self.grand_total = flt(invoice.total_taxes_and_charges), flt(invoice.grand_total)
			return invoice
		self.tax_total, self.grand_total = self.calculate_tax_preview(apply_discount=True)

	def validate_discount(self, subtotal, tax_total, grand_total):
		value = flt(self.discount_value or 0)
		if value < 0:
			frappe.throw(_("Discount value cannot be negative."))
		if value == 0:
			self.discount_amount = 0
			return
		if self.discount_type not in ("Percentage", "Amount"):
			frappe.throw(_("Choose Percentage or Amount for the discount."))
		if self.discount_scope not in ("Net Total", "Grand Total"):
			frappe.throw(_("Choose whether the discount applies to Net Total or Grand Total."))
		if not (self.discount_reason or "").strip():
			frappe.throw(_("Enter a reason for the discount."))
		if self.discount_type == "Percentage" and value > 100:
			frappe.throw(_("Discount percentage cannot exceed 100%."))
		base = flt(subtotal) if self.discount_scope == "Net Total" else flt(grand_total)
		effective_percent = value if self.discount_type == "Percentage" else (value / base * 100 if base else 0)
		self.check_discount_permission(effective_percent, grand_total)

	def check_discount_permission(self, effective_percent, grand_total):
		actor = frappe.session.user
		roles = set(frappe.get_roles(actor))
		pos_user = frappe.db.get_value("POS User", {"user": actor, "enabled": 1},
			["can_apply_manual_discount", "max_manual_discount_percent"], as_dict=True)
		if pos_user and not pos_user.can_apply_manual_discount:
			frappe.throw(_("Your POS User permissions do not allow manual discounts."), frappe.PermissionError)
		if self.flags.get("discount_approval_authorized"):
			return
		if not pos_user and roles & {"System Manager", "POS Manager"}:
			return
		limit = flt(pos_user.max_manual_discount_percent if pos_user else 0)
		if effective_percent > limit:
			frappe.throw(_("This POS User is limited to a {0}% discount. Ask a POS Manager to apply a higher discount.").format(limit))

	def get_brand_menu_categories(self):
		return brand_menu_categories(self.restaurant_brand)

	def build_recipe_snapshot(self, order_row, product, warehouse):
		components = get_recipe_components(product, order_row.qty, warehouse, self.order_type)
		for component in components:
			component["source_selling_product"] = product.name
		order_row.recipe_snapshot = serialize_json_rows(components)

	def append_modifier_recipe(self, order_row, product, modifier_qty, warehouse):
		components = parse_json_rows(order_row.recipe_snapshot)
		modifier_components = get_recipe_components(product, flt(order_row.qty) * flt(modifier_qty), warehouse, self.order_type)
		for component in modifier_components:
			component["source_selling_product"] = product.name
		components.extend(modifier_components)
		order_row.recipe_snapshot = serialize_json_rows(components)

	def prepare_priced_invoice(self, invoice):
		"""Retail invoices may provide customer-specific prices and exchange rates."""

	def calculate_tax_preview(self, apply_discount=False, return_invoice=False):
		"""Use ERPNext's invoice calculator so preview and checkout share tax rules."""
		from frappe.utils import nowdate

		store_company = frappe.db.get_value("Store", self.store, "company")
		session = frappe.get_doc("Cashier Session", self.cashier_session)
		profile = frappe.get_doc("POS Profile", session.pos_profile)
		invoice = frappe.new_doc("POS Invoice")
		invoice.company = store_company
		invoice.customer = self.customer or profile.customer
		invoice.pos_profile = profile.name
		invoice.is_pos = 1
		invoice.posting_date = nowdate()
		invoice.selling_price_list = profile.selling_price_list
		invoice.taxes_and_charges = self.sales_taxes_and_charges_template
		line_rates = []
		for row in self.items:
			active_qty = get_active_order_item_qty(row.qty, row.cancelled_qty)
			if not active_qty:
				continue
			invoice_row = invoice.append("items", {
				"item_code": row.item,
				"qty": active_qty,
				"uom": row.uom,
				"stock_uom": frappe.db.get_value("Item", row.item, "stock_uom"),
				"rate": row.selling_price,
				"price_list_rate": row.selling_price,
				"warehouse": row.warehouse if frappe.db.get_value("Item", row.item, "is_stock_item") else None,
			})
			if getattr(row, "stock_factor", None):
				invoice_row.conversion_factor = row.stock_factor
				invoice_row.stock_qty = active_qty * row.stock_factor
				invoice_row.use_serial_batch_fields = bool(row.batch_no or row.serial_no)
				invoice_row.batch_no = row.batch_no
				invoice_row.serial_no = row.serial_no
			line_rates.append((invoice_row, flt(row.selling_price), invoice_row.warehouse))
			for modifier in parse_json_rows(row.modifiers):
				modifier_product = frappe.get_doc("Selling Product", modifier.modifier_product)
				modifier_invoice_row = invoice.append("items", {
					"item_code": modifier_product.item,
					"qty": active_qty * flt(modifier.qty),
					"uom": modifier_product.uom,
					"stock_uom": frappe.db.get_value("Item", modifier_product.item, "stock_uom"),
					"rate": modifier.selling_price,
					"price_list_rate": modifier.selling_price,
					"warehouse": modifier.warehouse if modifier_product.maintain_stock else None,
				})
				line_rates.append((modifier_invoice_row, flt(modifier.selling_price), modifier_invoice_row.warehouse))

		actor = frappe.session.user
		try:
			# Cashiers can calculate their authorized order without direct access to
			# ERPNext accounting masters used by POS Invoice.set_missing_values.
			frappe.set_user("Administrator")
			with prevent_pos_item_price_autoinsert(invoice):
				invoice.set_missing_values()
				self.prepare_priced_invoice(invoice)
				apply_order_tax_template(invoice, self.sales_taxes_and_charges_template)
				if apply_discount:
					apply_order_discount(invoice, self)
				for invoice_row, rate, warehouse in line_rates:
					invoice_row.rate = rate
					invoice_row.price_list_rate = rate
					if warehouse:
						invoice_row.warehouse = warehouse
				invoice.calculate_taxes_and_totals()
				if return_invoice:
					return invoice
				return flt(invoice.total_taxes_and_charges), flt(invoice.grand_total)
		finally:
			frappe.set_user(actor)


class POSOrder(SalePricing, Document):
	def autoname(self):
		from rms.document_ids import id_prefix
		from rms.order_naming import next_pos_order_name

		if id_prefix(self):
			return  # A Slave's readable ID comes from rms.document_ids.autoname.
		self.name, self.naming_series = next_pos_order_name(self.store)

	def before_insert(self):
		if upstream(self):
			return
		self.status = "Open"
		self.business_date = (
			frappe.db.get_value("Cashier Session", self.cashier_session, "business_date")
			if self.cashier_session else None
		) or get_business_date(self.store)

	def validate(self):
		if upstream(self):
			validate_replica(self)
			return
		self.validate_transition()
		previous = self.get_doc_before_save()
		if previous and previous.status in ("Confirmed", "In Preparation", "Ready", "Paid", "Cancelled"):
			if self.status == "Paid":
				self.validate_payment_state()
				self.validate_terminal_state()
			elif self.status == "Cancelled":
				self.validate_terminal_state()
			return
		self.validate_context()
		if self.status in ("Paid", "Cancelled"):
			self.validate_payment_state()
			self.validate_terminal_state()
			return
		self.resolve_items()
		self.validate_payment_state()

	def validate_transition(self):
		previous = self.get_doc_before_save()
		if not previous:
			if self.status != "Open":
				frappe.throw(_("A new POS Order must start Open."))
			return

		allowed = {
			"Open": {"Open", "Pending Confirmation", "Confirmed", "Cancelled"},
			"Pending Confirmation": {"Pending Confirmation", "Confirmed", "Cancelled"},
			"Confirmed": {"Confirmed", "In Preparation", "Ready", "Paid", "Cancelled"},
			"In Preparation": {"In Preparation", "Ready", "Paid", "Cancelled"},
			"Ready": {"Ready", "Paid", "Cancelled"},
			"Paid": {"Paid"},
			"Cancelled": {"Cancelled"},
		}
		if self.status not in allowed.get(previous.status, set()):
			frappe.throw(_("Invalid POS Order status change from {0} to {1}.").format(previous.status, self.status))
		if previous.status in ("Confirmed", "In Preparation", "Ready", "Paid", "Cancelled"):
			self.compare_locked_snapshot(previous)

	def compare_locked_snapshot(self, previous):
		locked_fields = (
			"store",
			"restaurant_brand",
			"order_type",
			"cashier_session",
			"business_date",
			"sales_taxes_and_charges_template",
			"customer",
			"external_reference",
			"discount_type",
			"discount_scope",
			"discount_value",
			"discount_amount",
			"discount_reason",
		)
		for fieldname in locked_fields:
			if self.get(fieldname) != previous.get(fieldname):
				frappe.throw(_("Order context cannot change after confirmation."))
		if self.serialize_order_items() != self.serialize_order_items(previous):
			frappe.throw(_("Order items cannot be edited after they are confirmed."))

	def serialize_order_items(self, document=None):
		document = document or self
		fields = ("selling_product", "option_parent", "item", "qty", "cancelled_qty", "uom", "selling_price", "price_list", "amount", "warehouse", "notes")
		serialized = []
		for row in document.items:
			serialized.append(
				{
					"values": {fieldname: row.get(fieldname) for fieldname in fields},
					"modifiers": sorted(
						(
							modifier.modifier_group,
							modifier.modifier_product,
							flt(modifier.qty),
							flt(modifier.selling_price),
						)
						for modifier in parse_json_rows(row.modifiers)
					),
					"recipe": sorted(
						(
							component.item,
							flt(component.qty),
							component.uom,
							component.warehouse,
						)
						for component in parse_json_rows(row.recipe_snapshot)
					),
				}
			)
		return serialized

	def validate_context(self):
		store = frappe.db.get_value(
			"Store", self.store, ["company", "enabled"], as_dict=True
		)
		if not store or not store.enabled:
			frappe.throw(_("Select an enabled Store."))
		if not frappe.db.get_value("Restaurant Brand", self.restaurant_brand, "enabled"):
			frappe.throw(_("Select an enabled Brand."))
		if not frappe.db.exists(
			"Store Brand Assignment",
			{
				"parent": self.store,
				"parenttype": "Store",
				"restaurant_brand": self.restaurant_brand,
			},
		):
			frappe.throw(_("The selected Brand is not assigned to this Store."))

		order_type = frappe.db.get_value(
			"Order Type",
			self.order_type,
			["enabled", "require_external_reference"],
			as_dict=True,
		)
		if not order_type or not order_type.enabled:
			frappe.throw(_("Select an enabled Order Type."))
		tax_row = frappe.db.get_value(
			"Store Order Type Tax",
			{"parent": self.store, "parenttype": "Store", "order_type": self.order_type},
			"sales_taxes_and_charges_template",
		)
		if not tax_row:
			frappe.throw(_("Configure this Order Type and its Sales Taxes and Charges Template on the Store."))
		self.sales_taxes_and_charges_template = tax_row
		template_company = frappe.db.get_value(
			"Sales Taxes and Charges Template", tax_row, "company"
		)
		if template_company != store.company:
			frappe.throw(_("The Store tax template must belong to the Store Company."))

		session = frappe.db.get_value(
			"Cashier Session",
			self.cashier_session,
			["store", "user", "status", "business_date"],
			as_dict=True,
		)
		if not session or session.store != self.store or session.status != "Open":
			frappe.throw(_("Select an Open Cashier Session for the selected Store."))
		if self.business_date != session.business_date:
			frappe.throw(_("POS Order Business Date must match its Cashier Session."))

		if order_type.require_external_reference and not self.external_reference:
			frappe.throw(_("External Reference is required for this Order Type."))

	def validate_payment_state(self):
		if self.status != "Paid":
			return
		paid_total = sum(flt(row.amount) for row in self.payments)
		if self.pos_invoice:
			invoice = frappe.db.get_value("POS Invoice", self.pos_invoice,
				["rounded_total", "outstanding_amount", "docstatus", "customer"], as_dict=True)
			if not invoice or invoice.docstatus != 1 or (invoice.outstanding_amount and invoice.customer != self.customer):
				frappe.throw(_("Choose the submitted invoice for this customer."))
			expected_total = flt(invoice.rounded_total) - flt(invoice.outstanding_amount)
		else:
			from rms.pos_rounding import round_pos_payable
			rounding_method = frappe.db.get_value("Restaurant Brand", self.restaurant_brand, "pos_rounding_method") or "Nearest"
			expected_total = flt(round_pos_payable(self.grand_total, rounding_method), 2)
		if abs(paid_total - expected_total) > 0.01:
			frappe.throw(_("Payment amounts must equal the payable total."))

	def validate_terminal_state(self):
		previous = self.get_doc_before_save()
		if self.status == "Paid" and not self.pos_invoice:
			frappe.throw(_("A POS Invoice is required before marking an order Paid."))
		if self.status == "Paid" and any(parse_json_rows(row.recipe_snapshot) for row in self.items):
			stock_entry = frappe.db.get_value("Stock Entry", self.recipe_stock_entry, "docstatus") if self.recipe_stock_entry else 0
			if stock_entry != 1:
				frappe.throw(_("Submit the recipe Stock Entry before marking this order Paid."))
		if previous and previous.status == "Paid" and self.status == "Paid" and self.items != previous.items:
			frappe.throw(_("Paid order snapshots cannot be edited."))
