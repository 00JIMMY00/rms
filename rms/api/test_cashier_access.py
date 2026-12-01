import secrets
import unittest
from uuid import uuid4

import frappe

from rms import cashier_access
from rms.api import pos, retail_invoice
from rms.pos_rounding import round_pos_payable


class TestCashierAccess(unittest.TestCase):
	def test_profile_lock_switch_and_capabilities(self):
		if not frappe.conf.allow_tests:
			self.skipTest("Requires an isolated site with the retail demo store")
		original = frappe.session.user
		self.addCleanup(frappe.set_user, original)
		self.addCleanup(frappe.db.rollback)
		frappe.set_user("Administrator")
		email = f"test-cashier-{uuid4().hex}@example.test"
		account = frappe.get_doc(
			dict(
				doctype="User",
				email=email,
				first_name="Test Cashier",
				send_welcome_email=0,
				roles=[dict(role="POS Cashier")],
			)
		).insert()
		frappe.set_user(account.name)
		with self.assertRaises(frappe.PermissionError):
			pos.get_bootstrap()
		frappe.set_user("Administrator")
		operator = frappe.get_doc(
			dict(
				doctype="POS User",
				user=account.name,
				enabled=1,
				stores=[dict(store="Retail Demo Store")],
				can_checkout=1,
				can_request_returns=0,
			)
		).insert()
		pin = str(100000 + secrets.randbelow(900000))
		cashier_access.set_pin(operator.name, pin)
		frappe.set_user(account.name)
		pos.require_pos_action("can_checkout")
		with self.assertRaises(frappe.PermissionError):
			pos.require_pos_action("can_request_returns")

		def charge():
			shift = pos.open_session("Retail Demo Store")
			cart = dict(
				store="Retail Demo Store",
				brand="Retail Demo",
				order_type="Demo Counter Sale",
				client_id=str(uuid4()),
				lines=[dict(product="Demo Bottled Water", qty=1)],
			)
			total = float(round_pos_payable(retail_invoice.quote(cart)["total"]))
			res = retail_invoice.save(
				cart, [dict(mode_of_payment="Demo Cash", amount=total)], expected_total=total
			)
			return res["pos_invoice"], shift["name"]

		first, first_shift = charge()
		cashier_access.lock()
		with self.assertRaises(frappe.PermissionError):
			pos.get_bootstrap()
		with self.assertRaises(frappe.ValidationError):
			cashier_access.unlock("wrong")
		self.assertTrue(cashier_access.profile(allow_locked=True).terminal_locked)
		frappe.set_user("Administrator")
		self.assertNotEqual(cashier_access.profile().name, operator.name)
		second, second_shift = charge()
		self.assertNotEqual(first_shift, second_shift)
		for name, owner, shift in [
			(first, account.name, first_shift),
			(second, "Administrator", second_shift),
		]:
			self.assertEqual(
				frappe.db.get_value("POS Invoice", name, ["owner", "rms_retail_session"]), (owner, shift)
			)
		frappe.set_user(account.name)
		with self.assertRaises(frappe.PermissionError):
			pos.open_session("Retail Demo Store")
		cashier_access.unlock(pin)
		pos.require_pos_action("can_checkout")
		cashier_access.lock()
		key = frappe.cache.make_key("rms:pin-attempts:" + operator.name)
		self.addCleanup(frappe.cache.delete, key)
		for _ in range(5):
			with self.assertRaises(frappe.ValidationError):
				cashier_access.unlock("wrong")
		with self.assertRaises(frappe.PermissionError):
			cashier_access.unlock(pin)
		self.assertTrue(cashier_access.profile(allow_locked=True).terminal_locked)
		frappe.set_user("Administrator")
		operator.db_set("enabled", 0)
		frappe.set_user(account.name)
		with self.assertRaises(frappe.PermissionError):
			pos.get_bootstrap()
