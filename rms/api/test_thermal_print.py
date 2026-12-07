import json
import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import frappe

from rms import print_queue, thermal
from rms.api.print_spooler import matches_submission, spooler_status


class TestThermalOutput(unittest.TestCase):
	def test_spooler_distinguishes_stopped_queue_from_unverified_completion(self):
		job = {"job-state": 3, "job-state-reasons": "printer-stopped"}
		printer = {"printer-state": 5, "printer-state-message": "The printer is not responding."}
		self.assertEqual(spooler_status(job, printer), {
			"label": "CUPS stopped", "color": "orange", "detail": "The printer is not responding.",
		})
		self.assertEqual(spooler_status({"job-state": 9}, printer), {
			"label": "CUPS complete · output unverified", "color": "green", "detail": "",
		})

	def test_spooler_rejects_reused_job_id_if_cups_hides_the_job_name(self):
		job = frappe._dict(name="RMS-PRINT-1", completed_at=datetime(2026, 12, 6, 12))
		attrs = {"job-printer-uri": "ipp://localhost/printers/Front", "time-at-creation": 1796558400}
		with patch("rms.api.print_spooler.get_system_timezone", return_value="UTC"):
			self.assertTrue(matches_submission(job, "Front", attrs))
			self.assertFalse(matches_submission(job, "Back", attrs))
			self.assertFalse(matches_submission(job, "Front", {**attrs, "time-at-creation": 1796554400}))
			self.assertFalse(matches_submission(job, "Front", {**attrs, "job-name": "Another job"}))

	def test_dispatch_destination_uses_the_frozen_queue(self):
		for target, expected in (
			({"print_method": "System Queue", "queue_name": "Front Counter"}, ("Server CUPS", "Front Counter")),
			({"print_method": "Workstation USB", "queue_name": "POS-80-3"}, ("Workstation USB", "POS-80-3")),
			({"print_method": "Browser print dialog", "queue_name": "Browser print dialog"}, ("Browser print dialog", None)),
			({"print_method": "Network Socket", "host": "192.0.2.1", "port": 9100}, ("Network Socket", "192.0.2.1:9100")),
		):
			with self.subTest(expected=expected):
				channel, printer = expected
				self.assertEqual(print_queue.destination_details(target),
					dict(delivery_channel=channel, destination_printer=printer))

	def test_bilingual_copy_preserves_body_pixel_for_pixel(self):
		body = thermal.raster(
			[
				thermal.line("اسم طويل مع English 42 " * 6),
				thermal.line("الإجمالي / Total", "total", "72.00 EGP"),
			],
			512,
		)
		job = frappe._dict(copy_of="ORIGINAL", dot_width=512)
		with patch("frappe.db.get_value", return_value=thermal.encode_bitmap(body)):
			copy = thermal.job_bitmap(job)
		self.assertGreater(copy.height, body.height)
		self.assertEqual(
			copy.crop((0, copy.height - body.height, copy.width, copy.height)).tobytes(), body.tobytes()
		)
		self.assertTrue(thermal.commands(copy).endswith(b"\x1dV\x00"))


class TestThermalDelivery(unittest.TestCase):
	def setUp(self):
		self.job = frappe._dict(
			name="JOB",
			attempt_count=0,
			print_device="XP80",
			status="Queued",
			format_version="RMS thermal v1",
			bitmap=thermal.encode_bitmap(thermal.raster([thermal.line("TEST")], 512)),
			destination=json.dumps(dict(print_method="System Queue", queue_name="Counter")),
		)
		self.history = []

		def record(job, status, phase, error=None, next_attempt=None, spool_job_id=None):
			job.update(
				dict(status=status, delivery_phase=phase, last_error=error, next_attempt_at=next_attempt,
					spool_job_id=spool_job_id)
			)
			self.history.append((status, phase))

		for name, kw in [
			("rms.print_queue.record", dict(side_effect=record)),
			("rms.print_queue.now_datetime", dict(return_value=datetime(2026, 12, 5, 12, 0))),
			("frappe.db.rollback", {}),
			("rms.api.printing.time.sleep", {}),
		]:
			p = patch(name, **kw)
			p.start()
			self.addCleanup(p.stop)

	def test_interrupted_send_is_not_replayed(self):
		self.job.update(status="Printing", delivery_phase="Sending")
		with patch("rms.api.printing.print_cups") as submit:
			print_queue.deliver(self.job)
			submit.assert_not_called()
		self.assertEqual(self.job.status, "Check printer")

	def test_invalid_saved_destination_does_not_block_the_next_receipt(self):
		self.job.destination = "{"
		with patch("rms.api.printing.print_cups") as submit:
			print_queue.deliver(self.job)
		submit.assert_not_called()
		self.assertEqual(self.job.status, "Failed")

	def test_fresh_bitmap_supplies_the_same_bytes_as_the_saved_preview(self):
		image = thermal.decode_bitmap(self.job.bitmap)
		self.job.bitmap = None
		with patch("rms.thermal.job_bitmap", return_value=image), \
				patch("frappe.db.set_value") as persist, \
				patch("rms.thermal.decode_bitmap") as decode, \
				patch("rms.api.printing.print_cups", return_value=42) as submit:
			print_queue.deliver(self.job)
		decode.assert_not_called()
		persist.assert_called_once_with(print_queue.JOB, self.job.name, "bitmap", self.job.bitmap)
		self.assertEqual(submit.call_args.args[1], thermal.commands(thermal.decode_bitmap(self.job.bitmap)))

	def test_system_queue_submits_unchanged_escpos_through_pycups(self):
		self.job.destination = json.dumps(dict(print_method="System Queue", queue_name="Counter"))
		cups = MagicMock()
		spool_files = []

		def submit(queue, filename, title, options):
			spool = Path(filename)
			spool_files.append(spool)
			self.assertEqual(spool.read_bytes(), thermal.commands(thermal.decode_bitmap(self.job.bitmap)))
			self.assertEqual((queue, title, options), ("Counter", self.job.name, {"raw": ""}))
			self.assertEqual(self.history[-1], ("Printing", "Sending"))
			return 42

		print_file = cups.Connection.return_value.printFile
		print_file.side_effect = submit
		with patch.dict(sys.modules, cups=cups):
			print_queue.deliver(self.job)

		print_file.assert_called_once()
		self.assertEqual(self.job.spool_job_id, 42)
		self.assertFalse(spool_files[0].exists())
		self.assertEqual(self.job.status, print_queue.SUBMITTED)
		self.assertEqual(self.job.delivery_phase, "Accepted by CUPS (job 42)")

	def test_transient_connection_failure_reconnects_before_a_single_submission(self):
		connection = MagicMock()
		connection.printFile.return_value = 42
		cups = MagicMock()
		cups.Connection.side_effect = [RuntimeError("spooler restarting"), connection]
		with patch.dict(sys.modules, cups=cups):
			print_queue.deliver(self.job)
		self.assertEqual(cups.Connection.call_count, 2)
		connection.printFile.assert_called_once()
		self.assertEqual(self.job.status, print_queue.SUBMITTED)

	def test_cups_outage_retries_are_bounded_before_submission(self):
		cups = MagicMock()
		cups.Connection.side_effect = RuntimeError("failed to connect to server")
		with patch.dict(sys.modules, cups=cups):
			for attempt in (1, 2):
				print_queue.deliver(self.job)
				self.assertEqual(self.job.status, "Queued")
				self.assertEqual(self.job.next_attempt_at, self.job.started_at + timedelta(minutes=attempt))
			print_queue.deliver(self.job)  # Last recovery attempt.

		self.assertEqual(self.job.status, "Failed")
		self.assertIn("Cannot connect to CUPS for queue Counter", self.job.last_error)
		self.assertNotIn(("Printing", "Sending"), self.history)
		cups.Connection.return_value.printFile.assert_not_called()

	def test_lost_cups_submission_reply_is_ambiguous(self):
		self.job.destination = json.dumps(dict(print_method="System Queue", queue_name="Counter"))
		cups = MagicMock()
		print_file = cups.Connection.return_value.printFile
		print_file.side_effect = ConnectionError("lost queue reply")
		with patch.dict(sys.modules, cups=cups):
			print_queue.deliver(self.job)

		print_file.assert_called_once()
		self.assertEqual(self.job.status, "Check printer")


class TestPrintDrain(unittest.TestCase):
	def test_new_job_committed_while_releasing_idle_lock_is_woken(self):
		events = []

		def sql(statement, args):
			events.append("unlock" if "release_lock" in statement else "lock")
			return [(1,)]

		def head(endpoint):
			events.append("read")
			return "NEW" if "unlock" in events else None

		with patch("frappe.db.sql", side_effect=sql), \
				patch("frappe.db.commit", side_effect=lambda: events.append("commit")), \
				patch("rms.print_queue._first_pending", side_effect=head), \
				patch("rms.print_queue.wake") as wake:
			print_queue.drain("register")
		self.assertEqual(events, ["lock", "commit", "read", "unlock", "commit", "read"])
		wake.assert_called_once_with("register")

	def test_wakes_are_coalesced_per_transaction_and_reset_on_rollback(self):
		from frappe.utils import CallbackManager

		db = frappe._dict(after_commit=CallbackManager(), after_rollback=CallbackManager())
		with patch("frappe.db", db), patch("frappe.flags", frappe._dict()), patch("rms.print_queue.wake") as wake:
			print_queue.wake_after_commit("a")
			db.after_commit.reset()
			db.after_rollback.run()
			for endpoint in ("a", "b", "a", "usb:register"):
				print_queue.wake_after_commit(endpoint)
			wake.assert_not_called()
			db.after_commit.run()
			self.assertEqual([c.args[0] for c in wake.call_args_list], ["a", "b"])
