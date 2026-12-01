"""Draft fulfillment uses the native shipping rule and preserves line identities."""

from uuid import uuid4
from unittest import TestCase

import frappe
from frappe.utils import nowdate

from rms.api import pos, retail_documents, retail_fulfillment


class TestRetailFulfillment(TestCase):
	def test_quantity_address_charges_and_stale_draft(self):
		if not frappe.conf.get("allow_tests") or not frappe.db.exists("Store", "Retail Demo Store"):
			self.skipTest("Requires a seeded retail test register")
		user = frappe.session.user
		frappe.set_user("Administrator")
		self.addCleanup(frappe.set_user, user)
		self.addCleanup(frappe.db.rollback)
		store = "Retail Demo Store"
		if not pos.get_user_session(store):
			pos.open_session(store)
		shift = pos.get_user_session(store)
		operator = pos.get_active_pos_user("Administrator")
		frappe.db.set_value("POS User", operator, "can_use_retail_documents", 1)
		profile = frappe.get_doc("POS Profile", shift.pos_profile)
		co = frappe.get_doc("Company", profile.company)
		item = frappe.get_cached_value("Selling Product", "Demo Bottled Water", "item")
		kind = "Sales Order"
		name = retail_documents.create(
			store, kind, profile.customer, [{"item_code": item, "qty": 4}], nowdate(), str(uuid4())
		)
		address = frappe.get_doc(
			dict(
				doctype="Address",
				address_title="Shipping QA " + uuid4().hex[:6],
				address_type="Shipping",
				address_line1="10 Shop Street",
				city="Cairo",
				country="Egypt",
				links=[dict(link_doctype="Customer", link_name=profile.customer)],
			)
		).insert()
		rule = frappe.get_doc(
			dict(
				doctype="Shipping Rule",
				label="Delivery QA " + uuid4().hex[:6],
				shipping_rule_type="Selling",
				company=co.name,
				account=co.default_income_account,
				cost_center=co.cost_center,
				calculate_based_on="Fixed",
				shipping_amount=7,
			)
		).insert()
		review = retail_fulfillment.review(store, kind, name)
		self.assertIn(address.name, {a["name"] for a in review["addresses"]})
		line = review["items"][0]["id"]
		saved = retail_fulfillment.save(
			store, kind, name, review["modified"], {line: 2}, address.name, rule.name
		)
		doc = frappe.get_doc(kind, name)
		self.assertEqual(doc.items[0].qty, 2)
		self.assertEqual(doc.shipping_address_name, address.name)
		self.assertEqual(sum(r.tax_amount for r in doc.taxes if r.description == rule.label), 7)
		with self.assertRaisesRegex(frappe.ValidationError, "changed"):
			retail_fulfillment.save(store, kind, name, review["modified"], {line: 3})
		retail_fulfillment.save(store, kind, name, saved["modified"], {line: 2}, address.name, "")
		doc.reload()
		self.assertFalse(doc.shipping_rule)
		self.assertFalse(any(r.description == rule.label for r in doc.taxes))
