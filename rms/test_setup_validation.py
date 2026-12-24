"""Setup contracts checked without creating users, stock or accounting records."""
import unittest
from unittest.mock import patch

import frappe
from rms.rms.doctype.pos_action_reason.pos_action_reason import validate_pos_action_reason


class TestSetupValidation(unittest.TestCase):
	def doc(self, doctype, **values):
		return frappe.get_doc(dict(doctype=doctype, **values))

	def test_store_requires_exactly_one_default_brand(self):
		for flags in ([], [0], [1, 1]):
			store = self.doc("Store", brands=[dict(restaurant_brand=f"B{i}", is_default=f) for i, f in enumerate(flags)])
			with self.assertRaisesRegex(frappe.ValidationError, "exactly one"):
				store.validate_brands()

	def test_store_rejects_duplicate_or_disabled_brands(self):
		store = self.doc("Store", brands=[dict(restaurant_brand="B", is_default=1), dict(restaurant_brand="B")])
		with self.assertRaisesRegex(frappe.ValidationError, "only be added once"):
			store.validate_brands()
		store.set("brands", [dict(restaurant_brand="B", is_default=1)])
		with patch("frappe.db.exists", return_value=False):
			with self.assertRaisesRegex(frappe.ValidationError, "existing"):
				store.validate_brands()

	def test_store_warehouse_requires_same_company_enabled_leaf(self):
		store = self.doc("Store", company="C1", default_warehouse="W")
		for company, group, disabled in (("C2", 0, 0), ("C1", 1, 0), ("C1", 0, 1)):
			with patch("frappe.db.get_value", return_value=frappe._dict(company=company, is_group=group, disabled=disabled)):
				with self.assertRaisesRegex(frappe.ValidationError, "leaf Warehouse"):
					store.validate_defaults()
		with patch("frappe.db.get_value", return_value=frappe._dict(company="C1", is_group=0, disabled=0)):
			store.validate_defaults()

	def test_store_tax_template_must_belong_to_store_company(self):
		store = self.doc("Store", company="C1", order_type_taxes=[dict(order_type="OT", sales_taxes_and_charges_template="T")])
		with patch("frappe.db.get_value", side_effect=lambda dt, *a, **k: 1 if dt == "Order Type" else "C2"):
			with self.assertRaisesRegex(frappe.ValidationError, "Store Company"):
				store.validate_order_type_taxes()

	def test_store_rejects_duplicate_order_type_tax_assignments(self):
		store = self.doc("Store", order_type_taxes=[dict(order_type="OT"), dict(order_type="OT")])
		with patch("frappe.db.get_value", return_value=1):
			with self.assertRaisesRegex(frappe.ValidationError, "only one tax template"):
				store.validate_order_type_taxes()

	def test_menu_rejects_disabled_brand_and_duplicate_categories(self):
		menu = self.doc("Store Menu", restaurant_brand="B", categories=[dict(product_category="C"), dict(product_category="C")])
		with patch("frappe.db.get_value", return_value=0):
			with self.assertRaisesRegex(frappe.ValidationError, "enabled Brand"):
				menu.validate()
		with patch("frappe.db.get_value", return_value=1):
			with self.assertRaisesRegex(frappe.ValidationError, "only appear once"):
				menu.validate()

	def test_brand_menu_requires_matching_brand_and_enabled_menu(self):
		brand = self.doc("Restaurant Brand", name="B", menus=[dict(store_menu="M")])
		for result in (("OTHER", 1), ("B", 0)):
			with patch("frappe.db.get_value", return_value=result):
				with self.assertRaisesRegex(frappe.ValidationError, "belong to this Brand"):
					brand.validate()
		with patch("frappe.db.get_value", return_value=("B", 1)):
			brand.validate()

	def test_order_type_account_must_be_matching_company_leaf_and_root(self):
		order_type = self.doc("Order Type")
		for account in (dict(company="C2", root_type="Income", is_group=0), dict(company="C1", root_type="Income", is_group=1), dict(company="C1", root_type="Expense", is_group=0)):
			with patch("frappe.db.get_value", return_value=frappe._dict(account)):
				with self.assertRaises(frappe.ValidationError):
					order_type.validate_account("C1", "ACCOUNT", "Income")

	def test_reason_is_checked_for_enabled_and_action_scope(self):
		for enabled, scope in ((0, "Both"), (1, "Void")):
			with patch("frappe.get_doc", return_value=frappe._dict(enabled=enabled, applies_to=scope, reason="Reason")):
				with self.assertRaises(frappe.ValidationError):
					validate_pos_action_reason("R", "Return")
		with patch("frappe.get_doc", return_value=frappe._dict(enabled=1, applies_to="Both", reason="Reason")):
			self.assertEqual(validate_pos_action_reason("R", "Return"), "Reason")
