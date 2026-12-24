from types import SimpleNamespace
from unittest.mock import patch

import frappe
from frappe.tests.utils import FrappeTestCase

from rms.rms.doctype.selling_product.selling_product import SellingProduct, mirror_item_valuation_rate


def site(role, source=None):
	return (
		patch.dict(frappe.conf, {"arab_streaming_site_role": role}),
		patch("arab_streaming.streaming.context.replay_source", return_value=source),
	)


class TestValuationRate(FrappeTestCase):
	def validate(self, role="Master", source=None, **values):
		product = SimpleNamespace(**{"title": "Water", "maintain_stock": 1, "valuation_rate": 0, **values})
		conf, replay = site(role, source)
		with conf, replay:
			SellingProduct.validate_valuation_rate(product)

	def test_master_requires_a_rate_only_for_stock_products(self):
		for rate in (0, None, -1):
			with self.assertRaisesRegex(frappe.ValidationError, "Valuation Rate"):
				self.validate(valuation_rate=rate)
		self.validate(valuation_rate=5)
		self.validate(maintain_stock=0)

	def test_slave_receives_the_rate_instead_of_entering_it(self):
		self.validate(role="Slave")
		self.validate(role="Slave", source="peer")

	def test_product_saves_its_rate_on_the_item(self):
		saved = []
		item = SimpleNamespace(valuation_rate=5, db_set=lambda field, value: saved.append((field, value)))
		conf, replay = site("Master")
		with conf, replay, patch("frappe.get_doc", return_value=item):
			for rate in (5, 7):
				SellingProduct.sync_item_valuation_rate(
					SimpleNamespace(maintain_stock=1, valuation_rate=rate, item="ITEM")
				)
		self.assertEqual(saved, [("valuation_rate", 7)])

	def test_item_rate_is_shown_on_its_product_and_cannot_be_cleared_on_the_master(self):
		product = frappe._dict(name="P", title="Water", valuation_rate=5)
		for role, rate, allowed in (("Master", 7, True), ("Slave", 7, True), ("Master", 0, False)):
			conf, replay = site(role, "peer" if role == "Slave" else None)
			with (
				conf,
				replay,
				patch("frappe.db.get_value", return_value=product),
				patch("frappe.db.set_value") as write,
			):
				item = frappe._dict(name="ITEM", valuation_rate=rate)
				if allowed:
					mirror_item_valuation_rate(item)
					write.assert_called_once_with("Selling Product", "P", "valuation_rate", rate)
				else:
					self.assertRaises(frappe.ValidationError, mirror_item_valuation_rate, item)
					write.assert_not_called()

	def test_rate_streams_with_the_item_only(self):
		from arab_streaming.streaming.adapters import transferable_fields

		fields = lambda doctype: {field.fieldname for field in transferable_fields(frappe.get_meta(doctype))}
		self.assertIn("valuation_rate", fields("Item"))
		self.assertNotIn("valuation_rate", fields("Selling Product"))
