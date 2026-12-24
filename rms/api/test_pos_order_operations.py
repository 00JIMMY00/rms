import unittest
from unittest.mock import patch

import frappe

from rms.api.pos import assert_store_access, can_view_session_invoices, get_active_pos_user, get_pos_capabilities, get_pos_sales_history_filters, get_pos_user_scope_values, get_product_configuration, get_pos_invoice_print_html, is_pos_scope_allowed, require_pos_action, require_pos_scope, validate_payment_change
from rms.api.pos import allocate_change_to_order_payments


class TestPOSOrderOperations(unittest.TestCase):
	def test_product_configuration_returns_missing_regular_product_price_as_none(self):
		product = frappe._dict(name="PRODUCT-1", title="Unpriced Tea", enabled=1, has_options=0, uom="Nos",
			option_products=[], modifier_groups=[], modifier_options=[], resolve_price=lambda *args, **kwargs: None)
		with patch("rms.api.pos.require_pos_role"), patch("rms.api.pos.assert_store_access"), \
				patch("rms.api.pos.get_brands", return_value=[{"name": "BRAND-1"}]), \
				patch("rms.api.pos.get_order_types", return_value=[{"name": "Dine In"}]), \
				patch("rms.api.pos.frappe.get_doc", return_value=product), \
				patch("rms.api.pos.frappe.get_cached_value", return_value=1):
			configuration = get_product_configuration("PRODUCT-1", "STORE-1", "BRAND-1", "Dine In")
		self.assertIsNone(configuration["price"])
		self.assertEqual(configuration["options"], [])

	def test_product_configuration_marks_an_unpriced_child_option_without_a_price(self):
		child = frappe._dict(name="OPTION-1", title="Unpriced Tea - Small", enabled=1, has_options=0, uom="Nos",
			option_products=[], modifier_groups=[], modifier_options=[], resolve_price=lambda *args, **kwargs: None)
		parent = frappe._dict(name="PRODUCT-1", title="Unpriced Tea", enabled=1, has_options=1, uom="Nos", option_attribute="Size",
			option_products=[frappe._dict(option_product="OPTION-1", attribute_value="Small", sequence_id=1)],
			modifier_groups=[], modifier_options=[])
		with patch("rms.api.pos.require_pos_role"), patch("rms.api.pos.assert_store_access"), \
				patch("rms.api.pos.get_brands", return_value=[{"name": "BRAND-1"}]), \
				patch("rms.api.pos.get_order_types", return_value=[{"name": "Dine In"}]), \
				patch("rms.api.pos.frappe.get_doc", side_effect=[parent, child]), \
				patch("rms.api.pos.frappe.db.get_value", return_value=frappe._dict(title=child.title, enabled=1, has_options=0)), \
				patch("rms.api.pos.frappe.get_cached_value", return_value=1):
			configuration = get_product_configuration("PRODUCT-1", "STORE-1", "BRAND-1", "Dine In")
		self.assertTrue(configuration["has_options"])
		self.assertEqual(configuration["option_attribute"], "Size")
		self.assertEqual(configuration["options"][0]["attribute_value"], "Small")
		self.assertIsNone(configuration["options"][0]["price"])
		self.assertIsNone(configuration["options"][0]["price_list"])


	def test_cash_tender_over_total_returns_change(self):
		paid, change = validate_payment_change([
			{"mode_of_payment": "Cash", "amount": 200},
		], 155)
		self.assertEqual((paid, change), (200, 45))

	def test_non_cash_overpayment_returns_change(self):
		paid, change = validate_payment_change([
			{"mode_of_payment": "Card", "amount": 150},
			{"mode_of_payment": "Mobile Wallet", "amount": 120},
		], 106.02)
		self.assertEqual(paid, 270)
		self.assertAlmostEqual(change, 163.98)

	def test_order_payment_rows_net_card_overpayment_to_invoice_total(self):
		rows = allocate_change_to_order_payments([{"mode_of_payment": "Credit Card", "amount": 40}], 11.5)
		self.assertEqual(rows, [{"mode_of_payment": "Credit Card", "amount": 28.5}])

	def test_order_payment_rows_use_cash_first_then_card_for_change(self):
		rows = allocate_change_to_order_payments([
			{"mode_of_payment": "Cash", "amount": 5}, {"mode_of_payment": "Credit Card", "amount": 40}], 11.5, {"Cash"})
		self.assertEqual(rows, [{"mode_of_payment": "Credit Card", "amount": 33.5}])


	def test_sales_history_for_cashier_is_limited_to_all_their_sessions(self):
		filters = get_pos_sales_history_filters("STORE-1", "cashier@example.com", {"POS Cashier"}, ["SESSION-1", "SESSION-2"])
		self.assertEqual(filters["store"], "STORE-1")
		self.assertEqual(filters["status"], "Paid")
		self.assertEqual(filters["cashier_session"], ["in", ["SESSION-1", "SESSION-2"]])

	def test_sales_history_for_all_invoices_is_store_scoped_without_session_restriction(self):
		filters = get_pos_sales_history_filters("STORE-1", "cashier@example.com", {"POS Cashier"}, [], view_all=True)
		self.assertEqual(filters, {"store": "STORE-1", "status": "Paid", "pos_invoice": ["is", "set"]})

	def test_sales_history_hides_cashier_invoices_when_they_have_no_sessions(self):
		self.assertIsNone(get_pos_sales_history_filters("STORE-1", "cashier@example.com", {"POS Cashier"}, []))

	def test_sales_history_limits_managers_without_the_all_invoices_permission(self):
		filters = get_pos_sales_history_filters("STORE-1", "manager@example.com", {"POS Manager"}, ["SESSION-1"])
		self.assertEqual(filters["cashier_session"], ["in", ["SESSION-1"]])

	def test_sales_history_rejects_users_without_pos_role(self):
		with self.assertRaisesRegex(frappe.PermissionError, "not allowed to view POS sales history"):
			get_pos_sales_history_filters("STORE-1", "staff@example.com", {"Accounts User"}, [])

	def test_receipt_reprint_renders_paid_invoice_without_creating_another_sale(self):
		order = frappe._dict(name="ORDER-1", store="STORE-1", status="Paid", pos_invoice="POSINV-1",
			cashier_session="SESSION-1", restaurant_brand="BRAND-1", order_type="Takeaway")
		invoice = frappe._dict(docstatus=1, name="POSINV-1", pos_profile="Till A")
		with patch("rms.api.pos.require_pos_action"), patch("rms.api.pos.assert_store_access"), \
				patch("rms.api.pos.require_order_scope"), patch("rms.api.pos.frappe.get_doc", side_effect=[order, invoice]), \
				patch("rms.api.pos.frappe.get_roles", return_value=["POS Cashier"]), \
				patch("rms.api.pos.frappe.session", frappe._dict(user="cashier@example.com")), \
				patch("rms.api.pos.can_view_session_invoices", return_value=True), \
				patch("frappe.db.get_value", return_value=("Thermal 80mm", "Store Header")), \
				patch("frappe.db.exists", return_value=True), \
				patch("rms.api.pos.frappe.set_user") as set_user, \
				patch("rms.api.pos.frappe.get_print", return_value="<html>receipt</html>") as get_print, \
				patch("rms.api.pos.frappe.new_doc") as new_doc:
			result = get_pos_invoice_print_html("ORDER-1")
		self.assertEqual(result, "<html>receipt</html>")
		get_print.assert_called_once_with("POS Invoice", "POSINV-1", print_format="Thermal 80mm", no_letterhead=0, letterhead="Store Header")
		self.assertEqual([call.args[0] for call in set_user.call_args_list], ["Administrator", "cashier@example.com"])
		new_doc.assert_not_called()

	def test_cashier_cannot_reprint_another_sessions_invoice(self):
		order = frappe._dict(name="ORDER-1", store="STORE-1", status="Paid", pos_invoice="POSINV-1",
			cashier_session="OTHER-SESSION", restaurant_brand="BRAND-1", order_type="Takeaway")
		with patch("rms.api.pos.require_pos_action"), patch("rms.api.pos.assert_store_access"), \
				patch("rms.api.pos.require_order_scope"), patch("rms.api.pos.frappe.get_doc", return_value=order) as get_doc, \
				patch("rms.api.pos.frappe.get_roles", return_value=["POS Cashier"]), \
				patch("rms.api.pos.frappe.session", frappe._dict(user="cashier@example.com")), \
				patch("rms.api.pos.can_view_session_invoices", return_value=False), \
				patch("rms.api.pos.frappe.get_print") as get_print:
			with self.assertRaisesRegex(frappe.PermissionError, "own cashier sessions"):
				get_pos_invoice_print_html("ORDER-1")
		self.assertEqual(get_doc.call_count, 1)
		get_print.assert_not_called()

	def test_session_invoices_follow_the_all_invoices_permission(self):
		with patch("rms.api.pos.frappe.session", frappe._dict(user="cashier@example.com")), \
				patch("rms.api.pos.frappe.db.get_value", return_value="other@example.com"):
			for allowed in (True, False):
				with self.subTest(allowed=allowed), \
						patch("rms.api.pos.get_pos_capabilities", return_value={"can_view_all_invoices": allowed}):
					self.assertEqual(can_view_session_invoices("SESSION-1"), allowed)

	def test_role_without_pos_user_has_no_capabilities(self):
		with patch("rms.api.pos.get_active_pos_user", return_value=None), patch("rms.api.pos.frappe.get_roles", return_value=["POS Cashier"]):
			capabilities = get_pos_capabilities("cashier@example.com")
		self.assertFalse(any(capabilities.values()))

	def test_disabled_pos_user_capability_blocks_api_action(self):
		values = {fieldname: 1 for fieldname in (
			"can_view_open_orders", "can_view_sales_history", "can_reprint_receipts",
			"can_checkout", "can_apply_manual_discount", "can_cancel_orders", "can_request_returns",
		)}
		values["can_reprint_receipts"] = 0
		with patch("rms.api.pos.frappe.get_roles", return_value=["POS Cashier"]), \
				patch("rms.api.pos.frappe.session", frappe._dict(user="cashier@example.com")), \
				patch("rms.api.pos.get_active_pos_user", return_value="POS-USER-1"), \
				patch("rms.api.pos.frappe.db.get_value", return_value=frappe._dict(values)):
			with self.assertRaisesRegex(frappe.PermissionError, "permissions do not allow"):
				require_pos_action("can_reprint_receipts")

	def test_disabled_pos_user_cannot_fall_back_to_legacy_access(self):
		with patch("rms.api.pos.frappe.db.get_value", return_value=None), \
				patch("rms.api.pos.frappe.db.exists", return_value=True):
			with self.assertRaisesRegex(frappe.PermissionError, "POS User account is disabled"):
				get_active_pos_user("cashier@example.com")

	def test_pos_user_store_assignment_is_enforced(self):
		store = frappe._dict(name="STORE-1", enabled=1, pos_profile="PROFILE-1", company="COMPANY-1")
		with patch("rms.api.pos.frappe.db.get_value", side_effect=[store, "POS-USER-1"]), \
				patch("rms.api.pos.frappe.db.exists", return_value=False), \
				patch("frappe.session", frappe._dict(user="cashier@example.com")):
			with self.assertRaisesRegex(frappe.PermissionError, "not assigned to this Store"):
				assert_store_access("STORE-1")

	def test_pos_user_can_access_assigned_store(self):
		store = frappe._dict(name="STORE-1", enabled=1, pos_profile="PROFILE-1", company="COMPANY-1")
		with patch("rms.api.pos.frappe.db.get_value", side_effect=[store, "POS-USER-1"]), \
				patch("rms.api.pos.frappe.db.exists", return_value=True), \
				patch("frappe.session", frappe._dict(user="cashier@example.com")):
			self.assertEqual(assert_store_access("STORE-1"), store)

	def test_empty_pos_user_allowlist_means_unrestricted_scope(self):
		with patch("rms.api.pos.get_active_pos_user", return_value="POS-USER-1"), patch("rms.api.pos.frappe.get_all", return_value=[]):
			self.assertIsNone(get_pos_user_scope_values("brand"))
			self.assertTrue(is_pos_scope_allowed("brand", "BRAND-1"))

	def test_selected_pos_user_scope_rejects_unlisted_value(self):
		with patch("rms.api.pos.get_pos_user_scope_values", return_value={"BRAND-1"}), patch("rms.api.pos.frappe.throw", side_effect=frappe.PermissionError):
			with self.assertRaises(frappe.PermissionError):
				require_pos_scope("brand", "BRAND-2")


	def test_store_access_context_includes_store_name_for_session_and_order_creation(self):
		store = frappe._dict(name="STORE-1", enabled=1, pos_profile="PROFILE-1", company="COMPANY-1")
		with patch("frappe.db.get_value", side_effect=[store, "POS-USER-1"]) as get_value, \
				patch("frappe.db.exists", return_value=True), \
				patch("frappe.get_all", return_value=[]), \
				patch("frappe.session", frappe._dict(user="cashier@example.com")):
			self.assertEqual(assert_store_access("STORE-1").name, "STORE-1")
		self.assertEqual(get_value.call_args_list[0].args[:2], ("Store", "STORE-1"))


