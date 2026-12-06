import json
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

import frappe

from rms import print_queue, thermal
from rms.api import usb_print


class TestWorkstationDelivery(unittest.TestCase):
	def setUp(self):
		self.now = datetime(2026, 12, 6, 10, 15)
		self.job = frappe._dict(
			name="TEST-USB",
			store="Store",
			print_device="test",
			usb_terminal="register",
			attempt_count=0,
			status="Queued",
			queued_at=self.now,
			destination=json.dumps({"print_method": "Workstation USB"}),
			bitmap=thermal.encode_bitmap(thermal.raster([thermal.line("TEST")], 512)),
		)
		for target, result in [
			("rms.api.usb_print.now_datetime", self.now),
			("rms.api.usb_print.terminal", "register"),
			("frappe.db.get_value", self.job.name),
			("frappe.get_doc", self.job),
			("frappe.db.set_value", None),
			("rms.api.pos.assert_store_access", None),
		]:
			mock = patch(target, return_value=result)
			mock.start()
			self.addCleanup(mock.stop)
		mock = patch("rms.print_queue.record", side_effect=self.record)
		mock.start()
		self.addCleanup(mock.stop)

	def record(self, job, status, phase, error=None, next_attempt=None):
		job.update(dict(status=status, delivery_phase=phase, last_error=error, next_attempt_at=next_attempt))

	def test_legacy_usb_job_is_not_claimed_by_the_browser_dispatcher(self):
		self.assertIsNone(usb_print.claim(browser_print=1))
		self.assertEqual(self.job.status, "Queued")

	def test_browser_receipt_uses_native_print_and_distinct_audit_status(self):
		self.job.destination = json.dumps({"print_method": "Browser print dialog"})
		self.job.dot_width = 512
		self.assertIsNone(usb_print.claim())
		self.assertEqual(self.job.status, "Queued")
		slip = usb_print.claim(browser_print=1)
		self.assertEqual(slip["bitmap"], self.job.bitmap)
		self.assertNotIn("data", slip)
		usb_print.update(self.job.name, 1, "sending", "Browser print dialog")
		with self.assertRaises(frappe.ValidationError):
			usb_print.update(self.job.name, 1, "accepted")
		usb_print.update(self.job.name, 1, "dialog")
		self.assertEqual(self.job.status, "Print dialog requested")

	def test_foreign_workstation_cannot_collect_or_ack(self):
		with patch("rms.api.usb_print.terminal", return_value="another-register"):
			self.assertIsNone(usb_print.claim())
			with self.assertRaises(frappe.PermissionError):
				usb_print.update(self.job.name, 1, "accepted")
		self.assertEqual(self.job.status, "Queued")

	def test_interruption_states_and_stale_attempts(self):
		for phase, expected in ((usb_print.PREPARING, "Failed"), (usb_print.SENDING, "Check printer")):
			with self.subTest(phase=phase):
				self.job.update(
					status="Printing", delivery_phase=phase, next_attempt_at=self.now - timedelta(seconds=1)
				)
				usb_print._expire(self.job)
				self.assertEqual(self.job.status, expected)
		self.job.update(status="Printing", attempt_count=3, delivery_phase=usb_print.SENDING)
		with self.assertRaises(frappe.ValidationError):
			usb_print.update(self.job.name, 2, "accepted")

	def test_cups_worker_never_submits_a_usb_job(self):
		with patch("frappe.enqueue") as enqueue, patch("frappe.db.sql") as sql:
			print_queue.wake("usb:register")
			print_queue.drain("usb:register")
			sql.assert_not_called()
			enqueue.assert_not_called()
