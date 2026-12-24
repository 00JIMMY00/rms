import unittest
from types import SimpleNamespace
from unittest.mock import patch

import frappe

from rms import registers
from rms.migrations import store_pos_devices


class TestCashierDevices(unittest.TestCase):
	def test_ids_come_from_the_store_code_and_skip_used_numbers(self):
		self.assertEqual(registers.next_id("01", set()), "01-1")
		self.assertEqual(registers.next_id("Cairo / 2", {"cairo-2-1"}), "cairo-2-2")
		self.assertEqual(registers.next_id("القاهرة", set()), "pos-1")
		self.assertTrue(registers.valid_id("01-1"))
		for value in ("settings", "", None, "A1", "a/b", "-a"):
			self.assertFalse(registers.valid_id(value))

	def test_unknown_link_and_missing_printer_are_rejected(self):
		with patch("frappe.db.get_value", return_value=None), self.assertRaisesRegex(frappe.ValidationError, "not active"):
			registers.get_device("01-1")
		device = frappe._dict(printer="Gone", treasury="D")
		with patch("frappe.db.get_value", side_effect=[device, None]), self.assertRaisesRegex(frappe.ValidationError, "no longer available"):
			registers.get_device("01-1")

	def test_background_work_and_manager_approvals_skip_the_device_check(self):
		session = SimpleNamespace(treasury="D", user="cashier@example.com")
		with patch.object(registers, "current_device", side_effect=AssertionError("must not run")):
			with patch.object(frappe.local, "request", None, create=True):
				registers.assert_device(session)
			with patch.object(frappe.local, "request", SimpleNamespace(headers={}), create=True):
				registers.assert_device(session)  # The signed-in user is not this shift's cashier.
				registers.assert_device(SimpleNamespace(user=frappe.session.user))  # No drawer.

	def requiring_link(self, drawers, local=("A", "B")):
		def get_all(doctype, **kwargs):
			return list(drawers)

		with (
			patch.object(registers.frappe, "get_all", get_all),
			patch("rms.streaming_policy.is_store_operated_locally", lambda store: store in local),
			patch.object(registers, "uses_drawers", drawers.get),
		):
			return registers.stores_requiring_link("cashier")

	def test_shared_address_closes_only_when_every_local_store_has_drawers(self):
		self.assertEqual(self.requiring_link({"A": True, "B": True}), ["A", "B"])
		self.assertEqual(self.requiring_link({"A": True, "B": False}), [])
		self.assertEqual(self.requiring_link({"A": True, "Remote": False}), ["A"])
		self.assertEqual(self.requiring_link({"A": True}, local=()), [])  # The Master sells nothing.
		self.assertEqual(self.requiring_link({}), [])

	def migrate(self, stores):
		rows = [frappe._dict(register_id="test1", printer="P1")]
		with (
			patch("frappe.db.table_exists", return_value=True), patch("frappe.db.sql", return_value=rows),
			patch("frappe.get_all", return_value=stores), patch("frappe.delete_doc_if_exists") as delete,
			patch.object(store_pos_devices, "move") as move, patch("builtins.print") as output,
		):
			store_pos_devices.execute()
		self.assertEqual(delete.call_count, 2)
		return move, output

	def test_old_links_move_only_when_their_store_is_certain(self):
		move, output = self.migrate(["Only Store"])
		self.assertEqual(move.call_args.args[1], "Only Store")
		output.assert_not_called()
		move, output = self.migrate(["A", "B"])
		move.assert_not_called()
		self.assertIn("test1", output.call_args.args[0])
