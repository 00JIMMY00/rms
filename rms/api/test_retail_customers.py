import unittest
from unittest.mock import MagicMock, patch

import frappe

from rms.api import retail_customers as customers


class TestRetailCustomerAccount(unittest.TestCase):
	def test_account_keeps_debt_credit_and_receipts_separate(self):
		doc = MagicMock()
		doc.name = "CUSTOMER"
		doc.default_price_list = "Retail"
		doc.loyalty_program = "Rewards"
		with (
			patch.object(customers.pos, "require_pos_action") as access,
			patch.object(
				customers.pos,
				"assert_store_access",
				return_value=frappe._dict(company="COMPANY"),
			),
			patch.object(customers.pos, "_get_pos_customer", return_value=doc),
			patch.object(frappe, "has_permission", return_value=True),
			patch.object(
				frappe,
				"get_list",
				side_effect=[
					[
						frappe._dict(currency="EGP", amount=200),
						frappe._dict(currency="USD", amount=10),
					],
					[frappe._dict(currency="EGP", amount=-20)],
					[frappe._dict(currency="USD", amount=5)],
				],
			) as documents,
			patch(
				"erpnext.accounts.doctype.loyalty_program.loyalty_program.get_loyalty_details",
				return_value={"loyalty_points": 32},
			) as loyalty,
		):
			result = customers.account("STORE", "CUSTOMER")
		access.assert_called_once_with("can_view_sales_history")
		doc.check_permission.assert_called_once_with("read")
		loyalty.assert_called_once_with("CUSTOMER", "Rewards", company="COMPANY")
		self.assertEqual(result["points"], 32)
		self.assertEqual(
			result["receivable"],
			[{"currency": "EGP", "amount": 200}, {"currency": "USD", "amount": 10}],
		)
		self.assertEqual(result["credits"], [{"currency": "EGP", "amount": 20}])
		self.assertEqual(result["advances"], [{"currency": "USD", "amount": 5}])
		for query in documents.call_args_list:
			self.assertEqual(query.kwargs["filters"]["company"], "COMPANY")
			self.assertEqual(query.kwargs["filters"]["docstatus"], 1)
		debt, credit, receipts = documents.call_args_list
		self.assertEqual(debt.kwargs["filters"]["outstanding_amount"], [">", 0])
		self.assertEqual(credit.kwargs["filters"]["outstanding_amount"], ["<", 0])
		self.assertEqual(credit.kwargs["filters"]["customer"], "CUSTOMER")
		self.assertEqual(debt.kwargs["group_by"], "party_account_currency")
		self.assertEqual(receipts.kwargs["group_by"], "paid_from_account_currency")
		self.assertEqual(receipts.kwargs["filters"]["party"], "CUSTOMER")
		self.assertEqual(receipts.kwargs["filters"]["payment_type"], "Receive")

	def test_restricted_balance_is_unavailable(self):
		with (
			patch.object(frappe, "has_permission", return_value=False),
			patch.object(frappe, "get_list") as query,
		):
			self.assertIsNone(
				customers._visible_amounts(
					"Sales Invoice", {}, "outstanding_amount", "party_account_currency"
				)
			)
		query.assert_not_called()

	def test_group_and_tax_edits_require_master_permission_before_save(self):
		for extra in ({"customer_group": "Retail"}, {"tax_id": "1234"}):
			with (
				self.subTest(extra=extra),
				patch.object(customers.pos, "require_pos_role"),
				patch.object(customers.pos, "assert_store_access"),
				patch.object(
					frappe, "has_permission", side_effect=frappe.PermissionError
				) as permission,
				patch.object(customers.pos, "save_customer_details") as save,
			):
				with self.assertRaises(frappe.PermissionError):
					customers.save("STORE", "Example", [], **extra)
				permission.assert_called_once_with(
					"Customer", "create", doc=None, throw=True
				)
				save.assert_not_called()

	def test_contact_changes_invalidate_editor_revision(self):
		doc = frappe._dict(name="CUSTOMER", modified="2026-01-01")
		with patch.object(
			customers.pos,
			"get_customer_details",
			side_effect=[
				{"addresses": [{"city": "Cairo"}]},
				{"addresses": [{"city": "Giza"}]},
			],
		):
			first = customers._editor_details(doc, "STORE")
			second = customers._editor_details(doc, "STORE")
		self.assertNotEqual(first["revision"], second["revision"])
