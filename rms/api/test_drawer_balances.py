"""Who sees which drawers, and when a branch's figures count as current."""

import unittest
from unittest.mock import patch

import frappe
from arab_streaming.streaming import ownership
from frappe.utils import add_to_date, now_datetime

from rms.api import drawer_balances as api


class TestDrawerBalances(unittest.TestCase):
	STORES = [frappe._dict(name=n, title=n, company="C", streaming_branch=n) for n in ("A", "B", "C")]

	def stores(self, roles=("POS Manager",), pos_user=None, assigned=(), assignments=(), role=None, operates=()):
		def get_all(doctype, **kwargs):
			return {"Store": list(self.STORES), "POS User Store": list(assigned),
				"Store User Assignment": [frappe._dict(parent=p, user=u) for p, u in assignments]}[doctype]

		with patch.object(api.frappe, "get_all", get_all), patch.object(api.frappe, "get_roles", return_value=list(roles)), \
				patch.object(api.frappe, "db", frappe._dict(get_value=lambda *a, **k: pos_user)), \
				patch.object(api.frappe, "session", frappe._dict(user="me")), \
				patch.object(ownership, "can_operate_branch", lambda branch: branch in operates):
			return [row.name for row in api._stores(role)]

	def test_store_access(self):
		active = frappe._dict(name="me", enabled=1)
		self.assertEqual(self.stores(roles=("System Manager",), pos_user=active, assigned=["A"]), ["A", "B", "C"])
		self.assertEqual(self.stores(pos_user=active, assigned=["B"]), ["B"])
		self.assertEqual(self.stores(assignments=[("A", "other"), ("B", "me"), ("B", "other")]), ["B", "C"])
		self.assertEqual(self.stores(roles=("System Manager",), role="Slave", operates=("C",)), ["C"])
		with self.assertRaises(frappe.PermissionError):
			self.stores(pos_user=frappe._dict(name="me", enabled=0))

	def test_users_without_treasury_access_are_rejected(self):
		user = frappe.session.user
		try:
			frappe.set_user("Guest")
			with self.assertRaises(frappe.PermissionError):
				api.get_balances()
		finally:
			frappe.set_user(user)

	def connection(self, minutes, status="Connected"):
		at = add_to_date(now_datetime(), minutes=-minutes)
		with patch.object(api.frappe, "get_all", return_value=[frappe._dict(name="peer", connection_status=status)]), \
				patch.object(api.frappe, "db", frappe._dict(get_value=lambda *a, **k: at)):
			return api._connection("branch")["current"]

	def test_stale_branches_are_flagged(self):
		self.assertTrue(self.connection(1))
		self.assertFalse(self.connection(6))
		self.assertFalse(self.connection(1, "Disconnected"))
		self.assertEqual(api._connection(None), {"current": False, "at": None})
