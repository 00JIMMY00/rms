import json
import socket
import sys
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

import frappe

from rms import print_queue, thermal


class TestThermalOutput(unittest.TestCase):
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

	def test_report_paper_out_only_on_printer_reply(self):
		conn = MagicMock()
		conn.recv.side_effect = [b"\x12", b"\x72"]
		with self.assertRaisesRegex(ValueError, "Paper out"):
			print_queue.check_ready(conn)

	def test_missing_status_does_not_claim_paper_out(self):
		conn = MagicMock()
		conn.recv.return_value = b""
		with self.assertRaisesRegex(ConnectionError, "closed the status connection"):
			print_queue.check_ready(conn)


class TestThermalDelivery(unittest.TestCase):
	def setUp(self):
		self.job = frappe._dict(
			name="JOB",
			attempt_count=0,
			print_device="XP80",
			status="Queued",
			format_version="RMS thermal v1",
			bitmap=thermal.encode_bitmap(thermal.raster([thermal.line("TEST")], 512)),
			destination=json.dumps(dict(print_method="Network Socket", host="printer", port=9100)),
		)
		self.history = []

		def record(job, status, phase, error=None, next_attempt=None):
			job.update(
				dict(status=status, delivery_phase=phase, last_error=error, next_attempt_at=next_attempt)
			)
			self.history.append((status, phase))

		for name, kw in [
			("rms.print_queue.record", dict(side_effect=record)),
			("rms.print_queue.now_datetime", dict(return_value=datetime(2026, 12, 5, 12, 0))),
			("frappe.db.rollback", {}),
			("frappe.db.get_value", dict(side_effect=lambda dt, name, field: field == "enabled")),
			("rms.print_queue.time.sleep", {}),
		]:
			p = patch(name, **kw)
			p.start()
			self.addCleanup(p.stop)

	def test_ambiguous_write_never_replayed(self):
		with patch("socket.create_connection") as connect:
			sock = connect.return_value.__enter__.return_value
			sock.sendall.side_effect = ConnectionResetError("lost connection")
			print_queue.deliver(self.job)
		self.assertEqual(connect.call_count, 1)
		self.assertIn(("Printing", "Sending"), self.history)
		self.assertEqual(self.job.status, "Check printer")

	def test_crash_after_sending_never_opens_socket(self):
		self.job.update(status="Printing", delivery_phase="Sending")
		with patch("socket.create_connection") as connect:
			print_queue.deliver(self.job)
			connect.assert_not_called()
		self.assertEqual(self.job.status, "Check printer")

	def test_unreachable_retries_are_bounded(self):
		with patch("socket.create_connection", side_effect=socket.timeout("timed out")):
			for expected in ("Queued", "Queued", "Failed"):
				print_queue.deliver(self.job)
				self.assertEqual(self.job.status, expected)
		self.assertIn("printer:9100", self.job.last_error)
		self.assertNotIn(("Printing", "Sending"), self.history)

	def test_restart_before_write_is_safe(self):
		self.job.update(status="Printing", delivery_phase="Preparing")
		with patch("socket.create_connection") as connect:
			print_queue.deliver(self.job)
			connect.return_value.__enter__.return_value.sendall.assert_called_once()
		self.assertEqual(self.job.status, "Sent to printer")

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
		self.assertFalse(spool_files[0].exists())
		self.assertEqual(self.job.status, "Sent to printer")

	def test_cups_connection_failure_is_retryable(self):
		self.job.destination = json.dumps(dict(print_method="System Queue", queue_name="Counter"))
		cups = MagicMock()
		cups.Connection.side_effect = RuntimeError("failed to connect to server")
		with patch.dict(sys.modules, cups=cups):
			print_queue.deliver(self.job)

		self.assertEqual(self.job.status, "Failed")
		self.assertIn("Cannot connect to CUPS for queue Counter", self.job.last_error)
		self.assertNotIn(("Printing", "Sending"), self.history)

	def test_lost_cups_submission_reply_is_ambiguous(self):
		self.job.destination = json.dumps(dict(print_method="System Queue", queue_name="Counter"))
		cups = MagicMock()
		print_file = cups.Connection.return_value.printFile
		print_file.side_effect = ConnectionError("lost queue reply")
		with patch.dict(sys.modules, cups=cups):
			print_queue.deliver(self.job)

		print_file.assert_called_once()
		self.assertEqual(self.job.status, "Check printer")
