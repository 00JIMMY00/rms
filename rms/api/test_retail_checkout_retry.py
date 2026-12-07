"""Retry a durable retail checkout without posting or printing another sale."""

import json
from contextlib import ExitStack
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from rms.api import retail_invoice, thermal_print


class TestRetailCheckoutRetry(TestCase):
	def setUp(self):
		stack = ExitStack()
		self.addCleanup(stack.close)
		self.key = "6c432eae-5424-4be9-a12a-be5a36fbb634"
		self.cart = dict(client_id=self.key, store="Shop", brand="Retail", order_type="Sale",
			lines=[dict(product="Coffee", qty=1)])
		self.cash = [dict(mode_of_payment="Cash", amount=5.0)]
		self.payload = dict(cart=self.cart, payments=self.cash, on_account=False,
			expected_total=5.0, expected_currency="EGP", expected_rate=1.0, expected_quote="original")
		self.request = frappe._dict(status="Queued", request_id="Shift", owner="Cashier",
			data=json.dumps(self.payload), output=None)
		self.result = dict(status="Queued", job={"name": "PRINT-1"})
		session = frappe._dict(name="Shift", pos_profile="Profile",
			payments=[frappe._dict(mode_of_payment=mode) for mode in ("Cash", "Card")])
		stack.enter_context(patch.object(retail_invoice, "current_session", return_value=session))
		stack.enter_context(patch.object(retail_invoice.pos, "require_pos_action"))
		stack.enter_context(patch.object(thermal_print, "settings", return_value=frappe._dict(local_usb=False)))
		stack.enter_context(patch.object(frappe, "session", frappe._dict(user="Cashier")))
		stack.enter_context(patch.object(frappe.local, "response", frappe._dict(), create=True))
		self.db = stack.enter_context(patch.object(frappe, "db", Mock()))
		self.db.get_value.return_value = "Open"
		stack.enter_context(patch.object(retail_invoice.checkout_queue, "get_request", return_value=self.request))
		self.result_call = stack.enter_context(patch.object(retail_invoice.checkout_queue, "result", return_value=self.result))
		self.scope = stack.enter_context(patch.object(retail_invoice, "scope"))
		self.get_doc = stack.enter_context(patch.object(frappe, "get_doc"))
		self.price = stack.enter_context(patch.object(retail_invoice, "price"))
		self.print_job = stack.enter_context(patch.object(thermal_print, "_new"))

	def complete(self):
		pricing = dict(currency="EGP", base_currency="EGP", conversion_rate=1.0, quote_hash="original")
		self.invoice = frappe._dict(name="INV-1", rms_retail_key=self.key, rms_retail_session="Shift",
			docstatus=1, payments=[frappe._dict(self.cash[0])], rounded_total=5.0,
			rms_retail_cart=json.dumps(dict(self.cart, _pricing=pricing, _request_hash="existing-hash")))
		self.request.update(status="Completed", data=None, output=json.dumps(dict(pos_invoice="INV-1")))
		self.db.get_value.side_effect = lambda doctype, *args, **kwargs: "Open" if doctype == "Cashier Session" else self.invoice
		self.get_doc.return_value = self.invoice

	def prepare(self, cart=None, **kwargs):
		return retail_invoice.prepare_checkout_receipt(self.cart if cart is None else cart, parallel=True, **kwargs)

	def assert_matches_original(self):
		self.assertEqual(self.prepare(payment_method="Cash"), {"checkout": self.result})
		self.assertEqual(self.prepare(payments=[dict(mode_of_payment="Cash", amount=5)], automatic=True,
			expected_total=5, expected_quote="original"),
			{"checkout": self.result})
		self.assertEqual(self.prepare(cart=dict(self.cart, lines=[dict(self.cart["lines"][0], customFields={"note": "local"})]),
			payment_method="Cash"), {"checkout": self.result})
		self.price.assert_not_called()
		self.print_job.assert_not_called()

	def assert_changed_rejected(self, message):
		for args in (
			dict(cart=dict(self.cart, lines=[dict(product="Tea", qty=1)]), payment_method="Cash"),
			dict(payment_method="Card"), dict(payments=[dict(mode_of_payment="Cash", amount=10)]),
			dict(payments=self.cash, on_account=True), dict(payment_method="Cash", expected_total=6),
			dict(payment_method="Cash", expected_quote="changed"),
		):
			with self.subTest(args=args), self.assertRaisesRegex(frappe.ValidationError, message):
				self.prepare(**args)
		self.price.assert_not_called()
		self.print_job.assert_not_called()

	def test_queued_retry_checks_request_payload(self):
		self.assert_matches_original()
		self.assert_changed_rejected("already queued with different details")
		self.assertNotIn("rms_existing_invoice", frappe.local.response)
		self.get_doc.assert_not_called()

	def test_completed_retry_checks_posted_invoice_after_payload_is_cleared(self):
		self.complete()
		self.assert_matches_original()
		self.assert_changed_rejected("already saved as INV-1 using Cash")
		self.assertEqual(frappe.local.response["rms_existing_invoice"], "INV-1")
		self.scope.assert_called_with(self.invoice)

	def test_split_payment_order_and_cash_change_preserve_the_original_tender(self):
		payments = [dict(mode_of_payment="Card", amount=2), dict(mode_of_payment="Cash", amount=10)]
		self.complete()
		self.invoice.payments = [frappe._dict(row) for row in payments]
		self.invoice.change_amount = 7
		self.assertEqual(self.prepare(payments=list(reversed(payments))), {"checkout": self.result})
		with self.assertRaisesRegex(frappe.ValidationError, "using Card, Cash"):
			self.prepare(payments=[payments[0], dict(mode_of_payment="Cash", amount=3)])

	def test_full_credit_checkout_ignores_posted_zero_payment_placeholder(self):
		self.complete()
		self.invoice.payments = [frappe._dict(mode_of_payment="Cash", amount=0)]
		self.invoice.outstanding_amount = 5
		self.assertEqual(self.prepare(payments=[], on_account=True), {"checkout": self.result})
		with self.assertRaisesRegex(frappe.ValidationError, "already saved as INV-1"):
			self.prepare(payments=[], on_account=False)

	def test_saved_receipt_with_no_queue_record_stays_on_existing_f4_path(self):
		self.complete()
		with patch.object(retail_invoice.checkout_queue, "get_request", return_value=None):
			self.assertTrue(self.prepare(payment_method="Cash")["already_saved"])
			with self.assertRaisesRegex(frappe.ValidationError, "already saved as INV-1 using Cash"):
				self.prepare(payment_method="Card")
		self.assertEqual(frappe.local.response["rms_existing_invoice"], "INV-1")
		self.result_call.assert_not_called()
		self.print_job.assert_not_called()

	def test_direct_save_conflict_identifies_original_invoice(self):
		self.complete()
		self.db.get_value.side_effect = ["Open", self.invoice]
		with patch.object(retail_invoice.checkout_queue, "require_idle"), self.assertRaisesRegex(
			frappe.ValidationError, "already saved as INV-1 using Cash"
		):
			retail_invoice.save(self.cart, payments=[dict(mode_of_payment="Card", amount=5.0)],
				expected_total=5, expected_currency="EGP", expected_rate=1, expected_quote="original")
		self.assertEqual(frappe.local.response["rms_existing_invoice"], "INV-1")
		self.price.assert_not_called()
		self.print_job.assert_not_called()

	def test_direct_retry_compares_equivalent_tenders_and_checked_prices(self):
		self.complete()
		self.invoice.payments = [frappe._dict(mode_of_payment="Cash", amount=2.0),
			frappe._dict(mode_of_payment="Card", amount=3.0)]
		args = dict(
			payments=[dict(mode_of_payment="Card", amount=3), dict(mode_of_payment="Cash", amount="2.00")],
			expected_currency="EGP", expected_rate=1, expected_quote="original", expected_total=5, print_receipt=False,
		)
		self.assertEqual(retail_invoice.save(self.cart, **args)["pos_invoice"], "INV-1")
		for change in (dict(expected_currency="USD"), dict(expected_rate=2), dict(expected_total=6), dict(expected_quote="changed")):
			with self.subTest(change=change), self.assertRaisesRegex(frappe.ValidationError, "already saved"):
				retail_invoice.save(self.cart, **dict(args, **change))
		self.price.assert_not_called()
		self.print_job.assert_not_called()

	def test_direct_retry_preserves_the_explicit_credit_due_date(self):
		self.complete()
		self.invoice.payments = [frappe._dict(mode_of_payment="Cash", amount=2.0)]
		self.invoice.outstanding_amount = 3
		self.invoice.due_date = "2026-12-15"
		args = dict(payments=[dict(mode_of_payment="Cash", amount=2)], expected_total=5,
			credit_due_date=self.invoice.due_date, print_receipt=False)
		self.assertEqual(retail_invoice.save(self.cart, **args)["pos_invoice"], "INV-1")
		with self.assertRaisesRegex(frappe.ValidationError, "already saved"):
			retail_invoice.save(self.cart, **dict(args, credit_due_date="2026-12-18"))
		self.price.assert_not_called()
