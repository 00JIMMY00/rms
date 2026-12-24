import re

import frappe
from frappe import _
from frappe.model.document import Document


class Store(Document):
	def onload(self):
		from rms.streaming_targets import store_connection

		store_connection(self)

	def validate(self):
		self.store_code = (self.store_code or "").strip()
		self.validate_abbreviation()
		self.validate_streaming_branch()
		self.validate_brands()
		self.validate_defaults()
		self.validate_order_type_taxes()
		self.validate_pos_devices()

	def validate_abbreviation(self):
		self.abbreviation = (self.abbreviation or "").strip().upper()
		# An empty value is left to the mandatory check.
		if self.abbreviation and not re.fullmatch(r"[A-Z0-9]{2,6}", self.abbreviation):
			frappe.throw(_("Abbreviation must be 2 to 6 English letters or digits."))

	def validate_streaming_branch(self):
		from rms.streaming_targets import ensure_store_scope

		ensure_store_scope(self)
		previous = self.get_doc_before_save()
		if self.get("streaming_branch") and frappe.db.exists("Store", {
			"streaming_branch": self.streaming_branch, "name": ["!=", self.name or ""],
		}):
			frappe.throw(_("A Streaming Branch can be linked to only one Store."))
		if previous and previous.get("streaming_branch") and previous.streaming_branch != self.get("streaming_branch"):
			for doctype, field in (("Master Instance", "restaurant_branch"),
				("Slave Instance", "restaurant_branch"), ("Streaming Peer State", "active_branch")):
				if frappe.db.exists(doctype, {field: previous.streaming_branch}):
					frappe.throw(_("Unlink the streaming pairing before changing this Store's Streaming Branch."))

	def validate_brands(self):
		brands = [row.restaurant_brand for row in self.brands if row.restaurant_brand]
		if len(brands) != len(set(brands)):
			frappe.throw(_("A brand can only be added once to a Store."))

		defaults = [row for row in self.brands if row.is_default]
		if len(defaults) != 1:
			frappe.throw(_("Select exactly one default Brand for this Store."))

		for brand in brands:
			if not frappe.db.get_value("Restaurant Brand", brand, "enabled"):
				frappe.throw(_("Brand {0} is disabled.").format(frappe.bold(brand)))

	def validate_defaults(self):
		if self.default_warehouse and self.company:
			warehouse = frappe.db.get_value(
				"Warehouse", self.default_warehouse, ["company", "is_group", "disabled"], as_dict=True
			)
			if not warehouse or warehouse.company != self.company or warehouse.is_group or warehouse.disabled:
				frappe.throw(_("Default Warehouse must be an enabled leaf Warehouse belonging to the selected Company."))

		if self.default_preparation_area:
			area = frappe.db.get_value(
				"Preparation Area", self.default_preparation_area, ["store", "enabled"], as_dict=True
			)
			if not area or area.store != self.name or not area.enabled:
				frappe.throw(_("Default Preparation Area must belong to this Store."))

		if self.pos_profile:
			profile_company = frappe.db.get_value("POS Profile", self.pos_profile, "company")
			profile_disabled = frappe.db.get_value("POS Profile", self.pos_profile, "disabled")
			if profile_company != self.company or profile_disabled:
				frappe.throw(_("POS Profile must be enabled and belong to the Store Company."))

	def validate_order_type_taxes(self):
		seen = set()
		for row in self.order_type_taxes:
			if row.order_type in seen:
				frappe.throw(_("Each Order Type can have only one tax template per Store."))
			seen.add(row.order_type)

			if not frappe.db.get_value("Order Type", row.order_type, "enabled"):
				frappe.throw(_("Order Type {0} is disabled.").format(frappe.bold(row.order_type)))

			template_company = frappe.db.get_value(
				"Sales Taxes and Charges Template", row.sales_taxes_and_charges_template, "company"
			)
			if self.company and template_company != self.company:
				frappe.throw(_("The Sales Taxes and Charges Template must belong to the Store Company."))

	def validate_pos_devices(self):
		from arab_streaming.streaming.context import replay_source
		from rms import registers, treasury

		if replay_source():
			return
		taken = {
			row.register_id: row.parent
			for row in frappe.get_all("Store POS Device", filters={"parenttype": "Store", "parent": ["!=", self.name or ""]},
				fields=["register_id", "parent"])
		}
		for row in self.pos_devices:
			row.register_id = registers.clean_id(row.register_id)
		used = set(taken) | {row.register_id for row in self.pos_devices if row.register_id}
		seen, drawers = set(), set()
		for row in self.pos_devices:
			if not row.register_id:
				row.register_id = registers.next_id(self.store_code, used)
				used.add(row.register_id)
			if not registers.valid_id(row.register_id):
				frappe.throw(_("Row {0}: use lowercase letters, digits, hyphens or underscores in the Link ID. Existing POS page names are reserved.").format(row.idx))
			if row.register_id in seen or row.register_id in taken:
				frappe.throw(_("Row {0}: Link ID {1} is already used by Store {2}.").format(
					row.idx, row.register_id, taken.get(row.register_id) or self.name))
			seen.add(row.register_id)
			if row.printer and not registers.network_printer(row.printer):
				frappe.throw(_("Row {0}: select a Server CUPS printer, or leave the printer empty.").format(row.idx))
			if not row.enabled:
				continue
			drawer = frappe.db.get_value("Treasury", row.treasury, ["store", "treasury_type", "enabled"], as_dict=True) if row.treasury else None
			if not drawer or drawer.store != self.name or drawer.treasury_type != treasury.DRAWER or not drawer.enabled:
				frappe.throw(_("Row {0}: choose an enabled Cashier Drawer from this Store.").format(row.idx))
			if row.treasury in drawers:
				frappe.throw(_("Row {0}: each device needs its own drawer.").format(row.idx))
			drawers.add(row.treasury)
		self.validate_open_drawers(drawers)

	def validate_open_drawers(self, drawers):
		"""A shift can only be closed from its device, so keep that device until then."""
		previous = self.get_doc_before_save()
		removed = {row.treasury for row in previous.pos_devices if row.enabled and row.treasury} - drawers if previous else set()
		if removed and (shift := frappe.db.get_value("Cashier Session",
				{"treasury": ["in", list(removed)], "status": ["in", ["Open", "Closing"]]}, "name")):
			frappe.throw(_("Close shift {0} before removing or changing its device.").format(shift))
