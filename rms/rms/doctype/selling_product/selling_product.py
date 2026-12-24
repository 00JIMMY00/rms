import hashlib
import json
import re
from decimal import Decimal, InvalidOperation

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.model.naming import make_autoname
from frappe.utils import flt

from rms.recipe import get_additional_recipe_order_types
from rms.rms.doctype.selling_product_modifier_group.selling_product_modifier_group import (
	get_minimum_selections,
	validate_product_limits,
)


class SellingProduct(Document):
	def before_insert(self):
		self.create_erpnext_item()

	def before_validate(self):
		# The site's default warehouse is prefilled by field name, without a store.
		if (
			self.is_new() and not self.default_store and self.default_warehouse
			and self.default_warehouse == frappe.defaults.get_user_default("default_warehouse")
		):
			self.default_warehouse = None

	def validate(self):
		self.validate_category()
		self.validate_valuation_rate()
		self.validate_item_ownership()
		self.validate_default_warehouse()
		self.validate_options_and_prices()
		self.validate_barcodes()
		self.validate_option_attribute()
		self.validate_recipe()
		self.validate_store_rows()
		self.validate_modifiers()

	def on_update(self):
		if self.item and frappe.db.exists("Item", self.item):
			values = {
				"disabled": 0 if self.enabled else 1,
				"allow_negative_stock": int(bool(self.allow_negative_stock)),
			}
			if self.has_value_changed("title"):
				values["item_name"] = self.title
			frappe.db.set_value(
				"Item", self.item,
				values,
				update_modified=False,
			)
			self.sync_item_valuation_rate()
			self.sync_item_barcodes()
			self.sync_erpnext_prices()

	def get_effective_defaults(self, store):
		"""Resolve Store-specific product settings using Product → Category → Store fallback."""
		store_doc = frappe.get_doc("Store", store)
		category = frappe.get_doc("Product Category", self.product_category)

		warehouse = None
		if self.default_store == store:
			warehouse = self.default_warehouse
		if not warehouse and category.default_warehouse:
			# A menu category may be shared by stores in different companies.
			# Inherit its warehouse only when it is valid for the active store.
			category_warehouse = frappe.db.get_value(
				"Warehouse", category.default_warehouse, ["company", "is_group", "disabled"], as_dict=True
			)
			if (
				category_warehouse
				and category_warehouse.company == store_doc.company
				and not category_warehouse.is_group
				and not category_warehouse.disabled
			):
				warehouse = category.default_warehouse
		if not warehouse:
			warehouse = store_doc.default_warehouse

		preparation_areas = [
			row.preparation_area for row in self.print_routes if row.store == store
		]
		if not preparation_areas and category.default_preparation_area:
			category_store = frappe.db.get_value(
				"Preparation Area", category.default_preparation_area, "store"
			)
			if category_store == store:
				preparation_areas = [category.default_preparation_area]
		if not preparation_areas and store_doc.default_preparation_area:
			preparation_areas = [store_doc.default_preparation_area]

		return {"warehouse": warehouse, "preparation_areas": preparation_areas}

	def create_erpnext_item(self):
		if self.item:
			from arab_streaming.streaming.context import replay_source

			if replay_source():
				# The authenticated replay resolves this dependency before inserting
				# the product. Reuse its identity; normal ownership/UOM checks follow.
				item = frappe.get_doc("Item", self.item)
				item.check_permission("read")
				self.valuation_rate = item.valuation_rate
				return
			frappe.throw(_("The ERPNext Item is created automatically and cannot be selected manually."))

		if not self.product_category or not self.uom:
			frappe.throw(_("Select a Product Category and Unit of Measure before saving."))

		category = frappe.get_doc("Product Category", self.product_category)
		if not category.enabled or not category.item_group:
			frappe.throw(_("Select an enabled Product Category with an Item Group."))

		item_code = make_autoname("RMS-ITEM-.YYYY.-.#####")
		item = frappe.get_doc(
			{
				"doctype": "Item",
				"item_code": item_code,
				"item_name": self.title,
				"item_group": category.item_group,
				"stock_uom": self.uom,
				"is_stock_item": 1 if self.maintain_stock else 0,
				"valuation_rate": flt(self.valuation_rate) if self.maintain_stock else 0,
				"is_sales_item": 1,
				"is_purchase_item": 0,
				"allow_negative_stock": int(bool(self.allow_negative_stock)),
				"disabled": 0 if self.enabled else 1,
				"image": self.image,
			}
		).insert()
		self.item = item.name

	def validate_category(self):
		if not self.product_category:
			return
		category = frappe.db.get_value(
			"Product Category", self.product_category, ["enabled", "is_group", "item_group"], as_dict=True
		)
		if not category or not category.enabled or not category.item_group:
			frappe.throw(_("Select an enabled Product Category with an Item Group."))
		# Menu navigation can change independently of the existing stock item's
		# accounting classification. Category defaults still resolve at sale time.

	def validate_valuation_rate(self):
		"""Slaves post a sale with this cost, so a stock product cannot be saved without one."""
		if self.maintain_stock and owns_valuation_rate() and flt(self.valuation_rate) <= 0:
			frappe.throw(_("Enter a Valuation Rate for {0}. It is required when Maintain Stock is on.").format(self.title))

	def sync_item_valuation_rate(self):
		if not self.maintain_stock or not owns_valuation_rate():
			return
		item = frappe.get_doc("Item", self.item)
		if flt(item.valuation_rate) != flt(self.valuation_rate):
			# db_set publishes the Item, which carries the rate to the Slaves.
			item.db_set("valuation_rate", flt(self.valuation_rate))

	def validate_item_ownership(self):
		if self.item and frappe.db.exists(
			"Selling Product", {"item": self.item, "name": ["!=", self.name or ""]}
		):
			frappe.throw(_("Each Selling Product must own a unique ERPNext Item."))
		if self.item and frappe.db.exists("Item", self.item):
			item = frappe.db.get_value("Item", self.item, ["stock_uom", "is_stock_item"], as_dict=True)
			if item.stock_uom != self.uom or bool(item.is_stock_item) != bool(self.maintain_stock):
				frappe.throw(_("Unit of Measure and Maintain Stock must match the linked ERPNext Item."))

	def validate_default_warehouse(self):
		if bool(self.default_store) != bool(self.default_warehouse):
			frappe.throw(_("Choose both Store and Warehouse, or leave both empty to use fallback defaults."))
		if self.default_store and not frappe.db.get_value("Store", self.default_store, "enabled"):
			frappe.throw(_("The selected Store is disabled."))
		if self.default_store and self.default_warehouse:
			store_company = frappe.db.get_value("Store", self.default_store, "company")
			warehouse = frappe.db.get_value(
				"Warehouse", self.default_warehouse, ["company", "is_group", "disabled"], as_dict=True
			)
			if not warehouse or warehouse.company != store_company or warehouse.is_group or warehouse.disabled:
				frappe.throw(_("Default Warehouse must be an enabled leaf Warehouse belonging to the selected Store's Company."))

	def validate_barcodes(self):
		if not self.barcodes:
			return
		if self.has_options:
			frappe.throw(_("Add barcodes on the option products, not on the options parent."))

		from erpnext.stock.doctype.item.item import get_uom_conv_factor

		known = {}
		if self.item:
			known = dict(frappe.get_all(
				"UOM Conversion Detail", filters={"parenttype": "Item", "parent": self.item},
				fields=["uom", "conversion_factor"], as_list=True,
			))
		seen, factors = set(), {}
		for row in self.barcodes:
			row.barcode = (row.barcode or "").strip()
			if row.barcode in seen:
				frappe.throw(_("Barcode {0} is entered twice.").format(row.barcode))
			seen.add(row.barcode)
			row.uom = row.uom or self.uom
			if row.uom == self.uom:
				row.conversion_factor = 1
				continue
			row.conversion_factor = flt(row.conversion_factor) or flt(
				factors.get(row.uom) or known.get(row.uom) or get_uom_conv_factor(row.uom, self.uom)
			)
			if row.conversion_factor <= 0:
				frappe.throw(_("Barcode row {0}: enter how many {1} are in one {2}.").format(row.idx, self.uom, row.uom))
			if factors.setdefault(row.uom, row.conversion_factor) != row.conversion_factor:
				frappe.throw(_("All {0} barcodes must contain the same number of units.").format(row.uom))

	def sync_item_barcodes(self):
		"""Write changed barcodes to the linked Item, which the POS scans against."""
		from arab_streaming.streaming.context import replay_source

		if replay_source():
			# The Item arrives through its own stream event.
			return

		def signature(doc):
			return [
				(row.barcode, row.barcode_type or "", row.uom, flt(row.conversion_factor))
				for row in (doc.barcodes if doc else [])
			]

		if signature(self) == signature(self.get_doc_before_save()):
			return

		item = frappe.get_doc("Item", self.item)
		existing = {row.barcode: row for row in item.barcodes}
		rows = []
		for row in self.barcodes:
			target = existing.get(row.barcode) or {"barcode": row.barcode}
			target.update({"barcode_type": row.barcode_type, "uom": row.uom})
			rows.append(target)
		item.set("barcodes", rows)

		units = {row.uom: row for row in item.uoms}
		for uom, factor in {row.uom: row.conversion_factor for row in self.barcodes}.items():
			if uom == self.uom:
				continue
			if uom in units:
				units[uom].conversion_factor = factor
			else:
				item.append("uoms", {"uom": uom, "conversion_factor": factor})

		item.flags.from_selling_product = True
		item.save(ignore_permissions=True)

	def sync_erpnext_prices(self):
		"""Compile product rates into standard ERPNext Price Lists and Item Prices."""
		desired = {}
		can_sell = self.enabled and not self.has_options and (
			not self.is_modifier or self.can_be_sold_separately
		)
		if can_sell and self.selling_price is not None:
			for currency in self.get_price_currencies():
				price_list = self.get_price_list_name({}, currency)
				desired[price_list] = self.selling_price

		if can_sell:
			for row in self.selling_prices:
				for currency in self.get_price_currencies(row.store):
					conditions = {
						"store": row.store or "",
						"order_type": row.order_type or "",
						"restaurant_brand": row.restaurant_brand or "",
					}
					price_list = self.get_price_list_name(conditions, currency)
					desired[price_list] = row.selling_price

		for price_list_name, rate in desired.items():
			price_list = self.ensure_selling_price_list(price_list_name, self.get_price_list_currency(price_list_name))
			self.upsert_item_price(price_list, rate)

		for item_price in self.managed_item_prices():
			if item_price.price_list not in desired:
				frappe.delete_doc("Item Price", item_price.name, ignore_permissions=True, force=True)

	def managed_item_prices(self, price_list=None):
		# Generated rates use the ERPNext creation-date default with an open end date.
		return frappe.db.sql("""
			select name, price_list from `tabItem Price`
			where item_code=%(item)s and uom=%(uom)s and selling=1
			and (price_list=%(list)s or (%(list)s is null and price_list like 'RMS-SALES-%%'))
			and ifnull(batch_no,'')='' and ifnull(customer,'')='' and ifnull(supplier,'')=''
			and valid_upto is null and (valid_from is null or valid_from=date(creation))
			order by creation, name
		""", {"item": self.item, "uom": self.uom, "list": price_list}, as_dict=True)

	def get_price_currencies(self, store=None):
		if store:
			stores = [store]
		else:
			stores = frappe.get_all("Store", filters={"enabled": 1}, pluck="name")

		currencies = set()
		for store_name in stores:
			company = frappe.db.get_value("Store", store_name, "company")
			currency = frappe.db.get_value("Company", company, "default_currency") if company else None
			if currency:
				currencies.add(currency)

		if not currencies:
			currency = frappe.db.get_default("currency")
			if currency:
				currencies.add(currency)
		if not currencies:
			frappe.throw(_("Set a default currency before adding Selling Product prices."))
		return sorted(currencies)

	def get_price_list_name(self, conditions, currency):
		key = json.dumps([conditions, currency], sort_keys=True, separators=(",", ":"))
		digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:14].upper()
		labels = []
		if conditions.get("store"):
			labels.append(frappe.db.get_value("Store", conditions["store"], "store_code") or conditions["store"])
		else:
			labels.append("ANY-STORE")
		if conditions.get("order_type"):
			labels.append(conditions["order_type"])
		else:
			labels.append("ANY-TYPE")
		if conditions.get("restaurant_brand"):
			labels.append(
				frappe.db.get_value("Restaurant Brand", conditions["restaurant_brand"], "brand_code")
				or conditions["restaurant_brand"]
			)
		else:
			labels.append("ANY-BRAND")
		slug = "-".join(re.sub(r"[^A-Za-z0-9]+", "-", label).strip("-").upper()[:18] for label in labels)
		return f"RMS-SALES-{currency}-{slug}-{digest}"

	def get_price_list_currency(self, price_list_name):
		for currency in self.get_price_currencies():
			if self.get_price_list_name({}, currency) == price_list_name:
				return currency
		for row in self.selling_prices:
			for currency in self.get_price_currencies(row.store):
				conditions = {
					"store": row.store or "",
					"order_type": row.order_type or "",
					"restaurant_brand": row.restaurant_brand or "",
				}
				if self.get_price_list_name(conditions, currency) == price_list_name:
					return currency
		frappe.throw(_("Unable to resolve currency for generated Price List {0}.").format(price_list_name))

	def ensure_selling_price_list(self, name, currency):
		if frappe.db.exists("Price List", name):
			price_list = frappe.get_doc("Price List", name)
			if not price_list.enabled or not price_list.selling or price_list.currency != currency:
				price_list.enabled = 1
				price_list.buying = 0
				price_list.selling = 1
				price_list.currency = currency
				price_list.save(ignore_permissions=True)
			return name

		frappe.get_doc(
			{
				"doctype": "Price List",
				"price_list_name": name,
				"currency": currency,
				"enabled": 1,
				"buying": 0,
				"selling": 1,
				"price_not_uom_dependent": 0,
			}
		).insert(ignore_permissions=True)
		return name

	def upsert_item_price(self, price_list, rate):
		managed = self.managed_item_prices(price_list)
		if managed:
			item_price = frappe.get_doc("Item Price", managed[0].name)
			if item_price.price_list_rate == rate and item_price.selling and not item_price.buying:
				return
			item_price.price_list_rate = rate
			item_price.selling = 1
			item_price.buying = 0
			item_price.save(ignore_permissions=True)
			return

		frappe.get_doc(
			{
				"doctype": "Item Price",
				"item_code": self.item,
				"price_list": price_list,
				"uom": self.uom,
				"price_list_rate": rate,
				"selling": 1,
				"buying": 0,
			}
		).insert(ignore_permissions=True)

	def matching_price_rule(self, store, order_type, restaurant_brand):
		matches = []
		for row in self.selling_prices:
			if row.store and row.store != store:
				continue
			if row.order_type and row.order_type != order_type:
				continue
			if row.restaurant_brand and row.restaurant_brand != restaurant_brand:
				continue
			specificity = sum(bool(value) for value in (row.store, row.order_type, row.restaurant_brand))
			matches.append((row.priority, -specificity, row.name or "", row))
		return min(matches)[-1] if matches else None

	def resolve_price(self, store, order_type, restaurant_brand, strict=True, *, include_source=False, date=None):
		"""Return the applicable price list; the lowest numeric Priority wins."""
		date = date or frappe.utils.nowdate()
		row = self.matching_price_rule(store, order_type, restaurant_brand)
		currency = self.get_price_currencies(store)[0]
		if not row and self.selling_price is None:
			if strict:
				frappe.throw(_("No Selling Price matches this Store, Order Type, and Brand."))
			return None
		conditions = {field: row.get(field) or "" for field in ("store", "order_type", "restaurant_brand")} if row else {}
		price_list = self.get_price_list_name(conditions, currency)
		rate = frappe.db.get_value(
			"Item Price",
			{"item_code": self.item, "price_list": price_list, "uom": self.uom, "selling": 1,
					"batch_no": ["is", "not set"], "customer": ["is","not set"], "supplier": ["is","not set"],
					"valid_upto": ["is","not set"], "valid_from": ["<=", date]},
			"price_list_rate",
		)
		price = {"selling_price": rate if rate is not None else (row.selling_price if row else self.selling_price), "price_list": price_list}
		if include_source and row:
			price["source_row"] = row.name
		return price

	def validate_option_attribute(self):
		if not self.has_options or not self.option_attribute:
			return
		from erpnext.controllers.item_variant import validate_is_incremental, validate_item_attribute_value

		attribute = frappe.get_doc("Item Attribute", self.option_attribute)
		if attribute.disabled:
			frappe.throw(_("Choose an enabled Option Attribute."))
		allowed = [row.attribute_value for row in attribute.item_attribute_values]
		seen = set()
		for row in self.option_products:
			value = str(row.attribute_value if row.attribute_value is not None else "").strip()
			if not value:
				frappe.throw(_("Set an Attribute Value for option {0}.").format(row.option_product))
			key = value.casefold()
			if attribute.numeric_values:
				try:
					number = Decimal(value)
					if not number.is_finite():
						raise InvalidOperation
				except InvalidOperation:
					frappe.throw(_("Attribute Value must be a number."))
				validate_is_incremental(attribute, attribute.name, value, self.name)
				key = number.normalize()
			else:
				validate_item_attribute_value(allowed, attribute.name, value, self.name, from_variant=False)
			if key in seen:
				frappe.throw(_("Each option must have a different Attribute Value."))
			seen.add(key)
			row.attribute_value = value

	def validate_options_and_prices(self):
		if self.has_options:
			if self.maintain_stock:
				frappe.throw(_("An Options parent cannot also be maintained as a stock product."))
			if not self.option_products:
				frappe.throw(_("Add at least one option product."))
			if self.with_recipe or self.recipe or self.additional_recipe:
				frappe.throw(_("An options parent cannot have a recipe."))
			if self.selling_price not in (None, 0) or self.selling_prices:
				frappe.throw(_("Set prices on the option products, not on the options parent."))
			for row in self.option_products:
				option = frappe.db.get_value(
					"Selling Product", row.option_product, ["enabled", "has_options"], as_dict=True
				)
				if not option or not option.enabled:
					frappe.throw(_("Each option must be an enabled Selling Product."))
				if row.option_product == self.name or self.option_graph_reaches(row.option_product, self.name):
					frappe.throw(_("Selling Product options cannot contain a cycle."))
		else:
			if self.with_recipe and self.selling_price is not None and self.selling_price < 0:
				frappe.throw(_("Selling Price cannot be negative."))

		seen_rules = set()
		for row in self.selling_prices:
			if not row.store and not row.order_type and not row.restaurant_brand:
				frappe.throw(_("Each conditional price needs at least one condition."))
			key = (row.store or "", row.order_type or "", row.restaurant_brand or "")
			if key in seen_rules:
				frappe.throw(_("A conditional price condition set can only appear once."))
			seen_rules.add(key)
			if row.priority is None or row.priority < 0:
				frappe.throw(_("Priority must be zero or a positive number; lower numbers take precedence."))
			if row.store and not frappe.db.get_value("Store", row.store, "enabled"):
				frappe.throw(_("Price rules cannot target a disabled Store."))
			if row.order_type and not frappe.db.get_value("Order Type", row.order_type, "enabled"):
				frappe.throw(_("Price rules cannot target a disabled Order Type."))
			if row.restaurant_brand and not frappe.db.get_value("Restaurant Brand", row.restaurant_brand, "enabled"):
				frappe.throw(_("Price rules cannot target a disabled Brand."))
			if row.store and row.restaurant_brand and not frappe.db.exists(
				"Store Brand Assignment",
				{
					"parent": row.store,
					"parenttype": "Store",
					"restaurant_brand": row.restaurant_brand,
				},
			):
				frappe.throw(_("Price rule Brand must be assigned to its Store."))

	def option_graph_reaches(self, product_name, target_name, visited=None):
		visited = visited or set()
		if product_name == target_name:
			return True
		if product_name in visited:
			return False
		visited.add(product_name)
		for child in frappe.get_all("Selling Product Option", filters={"parent": product_name, "parenttype": "Selling Product"}, pluck="option_product"):
			if self.option_graph_reaches(child, target_name, visited):
				return True
		return False

	def validate_recipe(self):
		if self.with_recipe and self.maintain_stock:
			frappe.throw(_("Choose either a stock Item or a Recipe; a product cannot be both."))
		if not self.with_recipe:
			if self.recipe or self.additional_recipe:
				frappe.throw(_("Recipe rows require With Recipe to be enabled."))
			return

		if self.has_options:
			frappe.throw(_("An options parent cannot have a recipe."))
		if not self.recipe:
			frappe.throw(_("With Recipe requires at least one Base Recipe row."))

		base_items = set()
		for row in self.recipe:
			if row.item in base_items:
				frappe.throw(_("A Base Recipe Item can only appear once."))
			base_items.add(row.item)
			item = self.validate_stock_item(row.item)
			row.uom = item.stock_uom
			row.cost = item.valuation_rate or 0
			if not row.qty or row.qty <= 0:
				frappe.throw(_("Recipe quantities must be greater than zero."))
			if row.sub_recipe:
				bom = frappe.db.exists(
					"BOM",
					{"item": row.item, "is_active": 1, "docstatus": 1},
				)
				if not bom:
					frappe.throw(_("Sub Recipe requires an active, submitted BOM for Item {0}.").format(row.item))
			elif row.multi_level:
				frappe.throw(_("Multi-Level can only be selected when Sub Recipe is enabled."))

		additional_item_types = set()
		for row in self.additional_recipe:
			item = self.validate_stock_item(row.item)
			row.uom = item.stock_uom
			row.cost = item.valuation_rate or 0
			if not row.qty or row.qty <= 0:
				frappe.throw(_("Additional Recipe quantities must be greater than zero."))
			if not row.order_types:
				frappe.throw(_("Choose at least one Order Type for each Additional Recipe row."))
			order_types = get_additional_recipe_order_types(row.order_types)
			if not order_types:
				frappe.throw(_("Choose at least one Order Type for each Additional Recipe row."))
			for order_type in order_types:
				if not frappe.db.get_value("Order Type", order_type, "enabled"):
					frappe.throw(_("Order Type {0} is disabled.").format(frappe.bold(order_type)))
				key = (row.item, order_type)
				if key in additional_item_types:
					frappe.throw(_("An Additional Recipe Item can only appear once per Order Type."))
				additional_item_types.add(key)

	def validate_stock_item(self, item_code):
		item = (
			frappe.db.get_value(
				"Item", item_code, ["is_stock_item", "disabled", "stock_uom", "valuation_rate"], as_dict=True
			)
			if item_code
			else None
		)
		if not item or not item.is_stock_item or item.disabled:
			frappe.throw(_("Recipe components must be ERPNext Items with Maintain Stock enabled."))
		return item

	def validate_store_rows(self):
		availability_stores = [row.store for row in self.store_availability if row.store]
		if len(availability_stores) != len(set(availability_stores)):
			frappe.throw(_("Store Availability can only have one row per Store."))
		for store in availability_stores:
			if not frappe.db.get_value("Store", store, "enabled"):
				frappe.throw(_("Store Availability must reference an enabled Store."))

		exclusions = [(row.store, row.order_type) for row in self.store_order_type_exclusions]
		if len(exclusions) != len(set(exclusions)):
			frappe.throw(_("A Store and Order Type exclusion can only appear once."))
		for store, order_type in exclusions:
			if not frappe.db.get_value("Store", store, "enabled"):
				frappe.throw(_("Order Type exclusions must reference an enabled Store."))
			if not frappe.db.get_value("Order Type", order_type, "enabled"):
				frappe.throw(_("Order Type exclusions must reference an enabled Order Type."))

		for row in self.print_routes:
			area = frappe.db.get_value(
				"Preparation Area", row.preparation_area, ["store", "enabled", "has_kds", "has_printer"], as_dict=True
			)
			if not area or area.store != row.store or not area.enabled:
				frappe.throw(_("Preparation Area must belong to the Store selected on its print route."))
			if not area.has_kds and not area.has_printer:
				frappe.throw(_("Preparation Area must have KDS or Printer output enabled before it can be routed."))

		pairs = [(row.store, row.preparation_area) for row in self.print_routes]
		if len(pairs) != len(set(pairs)):
			frappe.throw(_("A Store and Preparation Area print route can only appear once."))

	def validate_modifiers(self):
		for row in self.modifier_groups:
			validate_product_limits(row)
		groups = [row.modifier_group for row in self.modifier_groups if row.modifier_group]
		if len(groups) != len(set(groups)):
			frappe.throw(_("A Modifier Group can only be added once."))
		for group in groups:
			if not frappe.db.get_value("Modifier Group", group, "enabled"):
				frappe.throw(_("Modifier Group {0} is disabled.").format(frappe.bold(group)))

		configured = set(groups)
		choices = {group: set() for group in groups}
		for row in self.modifier_options:
			if row.modifier_group not in configured:
				frappe.throw(_("Every Modifier Option must belong to a Modifier Group enabled on this product."))
			if row.modifier_product in choices[row.modifier_group]:
				frappe.throw(_("A modifier product can only appear once in the same group on this product."))
			choices[row.modifier_group].add(row.modifier_product)
			modifier = frappe.db.get_value(
				"Selling Product", row.modifier_product, ["enabled", "is_modifier", "item"], as_dict=True
			)
			if not modifier or not modifier.enabled or not modifier.is_modifier:
				frappe.throw(_("Modifier Options must reference enabled products marked Is Modifier."))
			row.cost = frappe.db.get_value("Item", modifier.item, "valuation_rate") or 0
		for row in self.modifier_groups:
			if get_minimum_selections(row) > len(choices.get(row.modifier_group, set())):
				frappe.throw(_("Minimum Selections cannot exceed the available choices on this product."))


def owns_valuation_rate():
	"""Costs are entered on the Master; a Slave only receives them."""
	from arab_streaming.streaming.context import replay_source

	return frappe.conf.get("arab_streaming_site_role") != "Slave" and not replay_source()


def mirror_item_valuation_rate(item, method=None):
	"""Item on_update: show the Item's rate on its product, on either site."""
	product = frappe.db.get_value(
		"Selling Product", {"item": item.name, "maintain_stock": 1}, ["name", "title", "valuation_rate"], as_dict=True
	)
	if not product or flt(product.valuation_rate) == flt(item.valuation_rate):
		return
	if owns_valuation_rate() and flt(item.valuation_rate) <= 0:
		frappe.throw(_("Enter a Valuation Rate for {0}. It is required when Maintain Stock is on.").format(product.title))
	# The product's own copy does not stream, so this publishes nothing.
	frappe.db.set_value("Selling Product", product.name, "valuation_rate", item.valuation_rate)


def mirror_item_barcodes(item, method=None, touch=True):
	"""Keep the product's barcode table equal to its Item when the Item is edited."""
	if item.flags.from_selling_product:
		return
	from arab_streaming.streaming.context import replay_source
	from arab_streaming.streaming.outbox import notify_persisted_change

	if replay_source():
		# The sender publishes the product itself; changing it here would conflict with that event.
		return
	product = frappe.db.get_value("Selling Product", {"item": item.name}, ["name", "uom"], as_dict=True)
	if not product:
		return

	factors = {row.uom: flt(row.conversion_factor) for row in item.uoms}
	wanted = [
		(row.barcode, row.barcode_type or "", row.uom or product.uom,
			1.0 if (row.uom or product.uom) == product.uom else factors.get(row.uom, 0.0))
		for row in item.barcodes
	]
	filters = {"parenttype": "Selling Product", "parent": product.name}
	current = [
		(row.barcode, row.barcode_type or "", row.uom, flt(row.conversion_factor))
		for row in frappe.get_all(
			"Selling Product Barcode", filters=filters,
			fields=["barcode", "barcode_type", "uom", "conversion_factor"], order_by="idx",
		)
	]
	if wanted == current:
		return

	before = frappe.get_doc("Selling Product", product.name)
	frappe.db.delete("Selling Product Barcode", filters)
	for idx, (barcode, barcode_type, uom, factor) in enumerate(wanted, 1):
		frappe.get_doc({
			"doctype": "Selling Product Barcode", **filters, "parentfield": "barcodes", "idx": idx,
			"barcode": barcode, "barcode_type": barcode_type, "uom": uom, "conversion_factor": factor,
		}).db_insert()
	if touch:
		# Make an already open product form reload instead of restoring old barcodes.
		frappe.db.set_value("Selling Product", product.name, "modified", frappe.utils.now())
	frappe.clear_document_cache("Selling Product", product.name)
	# These rows bypass the product's save, so publish it here (ignored during migrate).
	notify_persisted_change(before)
