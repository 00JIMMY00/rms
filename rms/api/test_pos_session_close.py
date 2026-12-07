import unittest
from unittest.mock import Mock, patch

import frappe

from rms.api.pos import _normalize_actual_amounts
from rms.api.retail_register import retry_failed_checkout
from rms.rms.doctype.cashier_session.cashier_session import CashierSession


class TestPOSSessionCloseCounts(unittest.TestCase):
	def test_explicit_zero_is_a_valid_actual_count(self):
		self.assertEqual(_normalize_actual_amounts({"Cash": 0, "Card": "0"}, ["Cash", "Card"]), {
			"Cash": 0, "Card": 0,
		})

	def test_blank_actual_count_is_rejected(self):
		with self.assertRaisesRegex(frappe.ValidationError, "Enter an actual amount"):
			_normalize_actual_amounts({"Cash": "   "}, ["Cash"])

	def test_missing_actual_count_is_rejected(self):
		with self.assertRaisesRegex(frappe.ValidationError, "Enter an actual amount"):
			_normalize_actual_amounts({}, ["Cash"])

	def test_non_numeric_actual_count_is_rejected(self):
		with self.assertRaisesRegex(frappe.ValidationError, "valid non-negative amount"):
			_normalize_actual_amounts({"Cash": "cash"}, ["Cash"])

	def test_negative_actual_count_is_rejected(self):
		with self.assertRaisesRegex(frappe.ValidationError, "valid non-negative amount"):
			_normalize_actual_amounts({"Cash": -1}, ["Cash"])

	def test_unconfigured_payment_method_is_rejected(self):
		with self.assertRaisesRegex(frappe.ValidationError, "payment methods configured"):
			_normalize_actual_amounts({"Cash": 10, "Bitcoin": 5}, ["Cash"])


class TestShiftCheckoutRecovery(unittest.TestCase):
	def setUp(self):
		self.db = Mock()
		patcher = patch.object(frappe, "db", self.db)
		patcher.start()
		self.addCleanup(patcher.stop)
		self.request = frappe._dict(name="RMS Retail Checkout-cart", status="Queued", reference_docname="PRINT-42",
			modified="2026-12-07 10:30:00")
		self.session = Mock(name="Cashier Session", status="Closing")
		self.session.name = "SHIFT-1"
		self.session.get_doc_before_save.return_value = frappe._dict(status="Open")
		self.session.unresolved_retail_checkouts.side_effect = (
			lambda **kwargs: CashierSession.unresolved_retail_checkouts(self.session, **kwargs)
		)

	def test_durable_checkout_blocks_close_until_worker_finishes(self):
		self.db.get_values.side_effect = [[self.request], []]
		with self.assertRaisesRegex(frappe.ValidationError, "PRINT-42"):
			CashierSession.validate_status_change(self.session)
		args, kwargs = self.db.get_values.call_args
		self.assertEqual(args[1], {"integration_request_service": "RMS Retail Checkout",
			"request_id": self.session.name, "status": ["in", ["Queued", "Failed"]]})
		self.assertTrue(kwargs["for_update"])
		CashierSession.validate_status_change(self.session)

	def test_failed_checkout_recovered_by_direct_save_does_not_block_close(self):
		self.request.status = "Failed"
		self.db.get_values.side_effect = [[self.request], ["cart"]]
		CashierSession.validate_status_change(self.session)
		args, kwargs = self.db.get_values.call_args
		self.assertEqual(args[1], {"docstatus": 1, "rms_retail_session": self.session.name, "rms_retail_key": ["in", ["cart"]]})
		self.assertTrue(kwargs["for_update"])

	def test_acknowledgement_only_cancels_the_exact_reviewed_failure(self):
		self.session.status = "Open"
		self.db.exists.return_value = False
		self.request.status = "Failed"
		self.db.get_values.side_effect = [[self.request], [], [self.request], []]
		with self.assertRaisesRegex(frappe.ValidationError, "has changed"):
			CashierSession.begin_closing(self.session, {self.request.name: "stale version"})
		self.db.set_value.assert_not_called()
		CashierSession.begin_closing(self.session, {self.request.name: self.request.modified})
		self.db.set_value.assert_called_once_with("Integration Request", self.request.name, "status", "Cancelled")

	def test_retry_only_wakes_the_stored_invoice_request(self):
		self.session.status = "Open"
		self.request.status = "Failed"
		self.db.get_value.return_value = "Open"
		self.db.get_values.side_effect = [[self.request], []]
		with patch("rms.api.retail_register.current_session", return_value=self.session), patch("rms.checkout_queue.wake") as wake:
			retry_failed_checkout("Store", self.request.name, self.request.modified)
			wake.assert_not_called()
			self.db.after_commit.add.call_args.args[0]()
			wake.assert_called_once_with(self.request.name)
		self.db.set_value.assert_called_once_with("Integration Request", self.request.name, {"status": "Queued", "error": None})
