"""Verify browsing and unit-cost history against a rollback-protected register purchase."""

from unittest import TestCase
from uuid import uuid4

import frappe
from frappe.utils import nowdate

from rms.api import pos, retail_documents, retail_purchase_catalog


class TestRetailPurchaseCatalog(TestCase):
	def test_last_posted_pack_rate_in_stock_units(self):
		if not frappe.conf.get("allow_tests"):
			self.skipTest("Requires an isolated retail test site")
		previous_user = frappe.session.user
		frappe.set_user("Administrator")
		self.addCleanup(frappe.set_user, previous_user)
		self.addCleanup(frappe.db.rollback)
		store = "Retail Demo Store"
		session = pos.get_user_session(store)
		if not session or session.status != "Open":
			self.skipTest("Requires the retail demo store and an open shift")
		operator = pos.get_active_pos_user(frappe.session.user)
		frappe.db.set_value("POS User", operator, "can_use_retail_documents", 1)
		code = "Catalog-" + uuid4().hex[:10]
		item = frappe.get_doc(
			{
				"doctype": "Item",
				"item_code": code,
				"item_name": code,
				"item_group": "Products",
				"stock_uom": "Nos",
				"is_stock_item": 1,
				"is_purchase_item": 1,
			}
		)
		item.append("uoms", {"uom": "Box", "conversion_factor": 6})
		item.append("barcodes", {"barcode": code + "-unit", "uom": "Nos"})
		item.insert()

		def entry():
			result = retail_purchase_catalog.catalog(store, code)
			self.assertFalse(result["has_more"])
			self.assertEqual(len(result["items"]), 1)
			return result["items"][0]

		self.assertIsNone(entry().rate)
		self.assertEqual(entry().barcode, code + "-unit")
		self.assertFalse(retail_purchase_catalog.catalog(store, code, start=1)["items"])
		supplier = frappe.get_doc(
			{
				"doctype": "Supplier",
				"supplier_name": code,
				"supplier_group": frappe.db.get_value("Supplier Group", {"is_group": 0}),
				"supplier_type": "Company",
			}
		).insert()
		name = retail_documents.create(
			store,
			"Purchase Invoice",
			party=supplier.name,
			items=[{"item_code": code, "uom": "Box", "qty": 2, "rate": 60}],
			date=nowdate(),
			request_id=str(uuid4()),
		)
		self.assertIsNone(entry().rate)
		doc = frappe.get_doc("Purchase Invoice", name)
		retail_documents.submit(store, doc.doctype, name, str(doc.modified))
		self.assertEqual(entry().rate, 10)
