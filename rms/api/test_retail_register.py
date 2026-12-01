import json
import unittest
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import Mock, patch

import frappe

from rms.api import retail_register


class TestRegisterRetries(unittest.TestCase):
	"""A lost first-save response must never silently ring up another basket."""

	def setUp(self):
		self.scope = ExitStack()
		self.addCleanup(self.scope.close)
		previous_flags = getattr(frappe.local, "flags", None)
		frappe.local.flags = frappe._dict(in_test=True)
		if previous_flags is None:
			self.addCleanup(delattr, frappe.local, "flags")
		else:
			self.addCleanup(setattr, frappe.local, "flags", previous_flags)
		self.scope.enter_context(
			patch.object(retail_register, "current_session", return_value=frappe._dict(name="S1"))
		)
		self.result = {"name": "ORDER-1", "modified": "2026-01-01 12:00:00", "appended_items": []}
		self.save = self.scope.enter_context(
			patch.object(retail_register.pos, "save_order", return_value=self.result)
		)
		self.record = SimpleNamespace(flags=frappe._dict(), insert=Mock())
		self.receipt = None

		def new_receipt(values):
			self.receipt = frappe._dict(values)
			return self.record

		db = Mock()
		db.get_value.side_effect = lambda doctype, *args, **kwargs: (
			"Open" if doctype == "Cashier Session" else self.receipt
		)
		self.scope.enter_context(patch.object(frappe, "db", db))
		self.scope.enter_context(patch.object(frappe, "get_doc", side_effect=new_receipt))
		self.scope.enter_context(patch.object(frappe, "as_json", side_effect=json.dumps))
		self.basket = {"store": "Branch", "items": [{"selling_product": "Bottle", "qty": 1}]}
		self.key = "a731eb82-8d77-4725-9fb2-3110e990da12"

	def test_first_save_and_identical_retry_share_one_order(self):
		self.assertEqual(retail_register.create_order(self.key, self.basket), self.result)
		self.assertEqual(
			retail_register.create_order(self.key, dict(reversed(self.basket.items()))), self.result
		)
		self.save.assert_called_once()
		self.record.insert.assert_called_once()

	def test_changed_cart_after_lost_response_returns_conflict(self):
		retail_register.create_order(self.key, self.basket)
		self.basket["items"][0]["qty"] = 2
		result = retail_register.create_order(self.key, self.basket)
		self.assertEqual(result, {"name": "ORDER-1", "modified": self.result["modified"], "conflict": True})
		self.save.assert_called_once()


class TestRegisterSettlement(unittest.TestCase):
	def setUp(self):
		stack = ExitStack()
		self.addCleanup(stack.close)
		self.order = frappe._dict(
			name="Order",
			store="Store",
			modified="2026-01-01 10:00:00",
			cashier_session="Shift",
			status="Confirmed",
			guest_checks=[],
		)
		stack.enter_context(patch.object(retail_register.pos, "require_pos_action"))
		stack.enter_context(patch.object(retail_register.pos, "assert_store_access"))
		stack.enter_context(patch.object(retail_register.pos, "require_order_scope"))
		stack.enter_context(
			patch.object(
				retail_register.pos,
				"get_user_session",
				return_value=frappe._dict(name="Shift", status="Open"),
			)
		)
		self.get_order = stack.enter_context(patch.object(frappe, "get_doc", return_value=self.order))
		self.pay = stack.enter_context(patch.object(retail_register.pos, "pay_order"))

	def test_stale_register_must_review_updated_total(self):
		self.assertEqual(retail_register.settle("Order", "2026-01-01 09:59:59", []), {"conflict": True})
		self.get_order.assert_called_once_with("POS Order", "Order", for_update=True)
		self.pay.assert_not_called()

	def test_retried_guest_payment_returns_existing_invoice(self):
		self.order.guest_checks = [frappe._dict(name="Guest A", status="Paid", pos_invoice="Invoice A")]
		self.assertEqual(
			retail_register.settle("Order", self.order.modified, [], guest_check_name="Guest A"),
			{"status": "Confirmed", "pos_invoice": "Invoice A"},
		)
		self.pay.assert_not_called()

	def test_checkout_confirms_pending_lines_only_on_submission(self):
		self.order["items"] = [frappe._dict(qty=1, sent_to_kitchen=0)]
		self.order.confirm = Mock()
		with patch.object(retail_register, "validate_register_tenders"):
			retail_register.settle("Order", self.order.modified, [{"mode_of_payment": "Cash", "amount": 10}])
		self.order.confirm.assert_called_once_with()
		self.pay.assert_called_once()


class TestRegisterTenderValidation(unittest.TestCase):
	def check(self, payments, deposit=0):
		def get_value(doctype, name, field):
			if doctype == "Restaurant Brand":
				return "No Rounding"
			return {"Till": "Cash", "Terminal": "Bank"}[name]

		with (
			patch.object(frappe, "get_cached_value", side_effect=get_value),
			patch.object(frappe, "throw", side_effect=frappe.ValidationError),
		):
			retail_register.validate_register_tenders(
				frappe._dict(grand_total=100, restaurant_brand="Brand"),
				None,
				[{"mode_of_payment": method, "amount": amount} for method, amount in payments],
				deposit,
				None,
				None,
				None,
			)

	def test_cash_can_fund_change_with_a_card_payment(self):
		self.check([("Till", "60.75"), ("Terminal", "60.00")])

	def test_card_amount_cannot_overpay_the_remaining_balance(self):
		with self.assertRaises(frappe.ValidationError):
			self.check([("Till", 40), ("Terminal", "75.01")], deposit=25)

	def test_amounts_must_be_valid_currency(self):
		for amount in ("1.001", "-1", "NaN", "Infinity"):
			with self.subTest(amount=amount), self.assertRaises(frappe.ValidationError):
				self.check([("Till", amount)])
