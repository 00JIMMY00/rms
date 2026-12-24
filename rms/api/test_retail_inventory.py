"""Ledger-backed tests for the seeded retail register, rolled back after each case."""

import unittest
from unittest.mock import patch
from decimal import Decimal
from uuid import uuid4

import frappe
from frappe.utils import add_days, today

from rms.api import pos, retail_credit, retail_invoice, retail_return
from rms.api import retail_inventory as inventory
from rms.pos_rounding import round_pos_payable
from rms.stock import create_material_receipt


class TestScaleFormats(unittest.TestCase):
	def test_weight_price_and_check_digit(self):
		code = "210013900735"
		check = (
			-sum(int(value) * (3 if i % 2 == 0 else 1) for i, value in enumerate(reversed(code))) % 10
		)
		self.assertEqual(
			inventory.parse_label(code + str(check), "21IIIIIWWWWWX", 3), ("00139", "W", Decimal(".735"))
		)
		self.assertEqual(inventory.parse_label(code, "21IIIIIPPPPP", 2), ("00139", "P", Decimal("7.35")))
		self.assertIsNone(inventory.parse_label("1234", "21IIIIIWWWWW", 3))
		for raw, mask, decimals in [
			(code + str((check + 1) % 10), "21IIIIIWWWWWX", 3),
			("210013900000", "21IIIIIWWWWW", 3),
			("219", "21IIIIIWWWWW", 3),
			(code, "21IIIIIWWPP", 3),
			(code, "21IIIIIWWWWW", 9),
		]:
			with (
				self.subTest(raw=raw, mask=mask, decimals=decimals),
				self.assertRaises(frappe.ValidationError),
			):
				inventory.parse_label(raw, mask, decimals)


class TestScanSnapshot(unittest.TestCase):
	def test_bulk_prices_units_and_warehouse_serials(self):
		product = dict(name="Coffee", item_code="C", price_list="Retail", price=3, factor=Decimal("1"),
			uom="Each", stock_uom="Each", has_modifiers=False, has_options=False, has_serial=True,
			has_batch=True, warehouse="Shop", with_recipe=False, barcode_units=[("001", "Box")])
		profile = {"rms_scan_tracking": True}
		def rows(doctype, **kwargs):
			if doctype == "UOM Conversion Detail":
				return [frappe._dict(parent="C", uom="Box", conversion_factor=Decimal("6"))]
			self.assertEqual(doctype, "Serial No")
			self.assertEqual(kwargs["filters"]["warehouse"], ["in", ["Shop"]])
			return [frappe._dict(name="SN1", item_code="C", warehouse="Shop", batch_no="B1")]
		prices = [frappe._dict(item_code="C", price_list="Retail", uom="Each", batch_no=batch,
			price_list_rate=value, valid_from="2026-01-01") for batch, value in (("B1", 7), ("", 5))]
		with patch.object(frappe, "get_all", side_effect=rows), patch.object(frappe.db, "sql", return_value=prices), \
			patch.object(inventory, "batch_options", return_value=[{"name": "B1"}]), \
			patch.object(frappe, "get_cached_value", return_value=1):
			index = inventory.scan_snapshot([product], profile, "Store", "Brand", "Retail", False)
		row = index["products"][0]
		self.assertEqual(row["serials"], [["SN1", "B1"]])
		self.assertEqual(row["units"]["Box"]["price"], 30)
		self.assertEqual(row["units"]["Each"]["batch_rates"], {"B1": 7})
		self.assertEqual(row["units"]["Each"]["price"], 5)

	def test_return_catalog_checks_permission_before_loading_items(self):
		from rms.api import retail_register
		with patch.object(retail_register, "current_session"), patch.object(retail_register, "_catalog") as menu, \
			patch.object(pos, "require_pos_capability", side_effect=frappe.PermissionError):
			with self.assertRaises(frappe.PermissionError):
				retail_register.scan_catalog("Shop", "Brand", "Sale", returning=1)
			menu.assert_not_called()


class TestRetailInventoryCycle(unittest.TestCase):
	def setUp(self):
		if not frappe.conf.get("allow_tests"):
			self.skipTest("Requires an isolated test site")
		self.addCleanup(frappe.set_user, frappe.session.user)
		frappe.set_user("Administrator")
		self.addCleanup(frappe.db.rollback)
		self.shift = pos.get_user_session("Retail Demo Store")
		if (
			not self.shift
			or self.shift.status != "Open"
			or not frappe.db.exists("Product Category", "Retail Demo Category")
		):
			self.skipTest("Requires an open Retail Demo Store fixture")
		self.ctx = {"store": self.shift.store, "brand": "Retail Demo", "order_type": "Demo Counter Sale"}
		self.company = frappe.get_cached_value("Store", self.shift.store, "company")
		self.profile = frappe.get_doc("POS Profile", self.shift.pos_profile)
		self.method = next(
			r.mode_of_payment
			for r in self.profile.payments
			if frappe.get_cached_value("Mode of Payment", r.mode_of_payment, "type") == "Cash"
		)
		for row in self.profile.payments:
			row.db_set("allow_in_returns", 1)
		frappe.db.set_value(
			"POS User", pos.get_active_pos_user("Administrator"), "can_create_retail_items", 1
		)

	def make_item(self, uom="Nos", price=30):
		name = inventory.create_item(
			self.ctx["store"],
			self.ctx["brand"],
			"Inventory test " + uuid4().hex[:10],
			"Retail Demo Category",
			uom,
			price,
			1,
			10,
		)
		self.product = frappe.get_doc("Selling Product", name)
		self.item = frappe.get_doc("Item", self.product.item)
		self.warehouse = self.product.get_effective_defaults(self.shift.store)["warehouse"]

	def receive(self, qty, **tracking):
		create_material_receipt(
			self.company,
			[
				dict(
					item=self.item.name,
					warehouse=self.warehouse,
					qty=qty,
					uom=self.item.stock_uom,
					basic_rate=4,
					**tracking,
				)
			],
		)

	def cart(self, qty=1, **fields):
		return dict(
			**self.ctx,
			client_id=str(uuid4()),
			customer=self.profile.customer,
			lines=[dict(key="a", product=self.product.name, qty=qty, **fields)],
		)

	def sale(self, cart):
		quote = retail_invoice.quote(cart)
		total = float(round_pos_payable(quote["total"]))
		result = retail_invoice.save(
			cart, [{"mode_of_payment": self.method, "amount": total}], expected_total=total
		)
		return frappe.get_doc("POS Invoice", result["pos_invoice"])

	def movement(self, doc):
		invoice = retail_credit.post_individual_invoice(doc)
		return sum(
			frappe.get_all(
				"Stock Ledger Entry",
				filters={"voucher_no": invoice.name, "item_code": self.item.name, "is_cancelled": 0},
				pluck="actual_qty",
			)
		)

	def refund(self, qty=1, **fields):
		cart = self.cart(qty, **fields)
		quote = retail_return.preview(cart)
		name = retail_return.submit(cart, "Refund", quote["amount"], self.method)
		self.assertEqual(retail_return.submit(cart, "Refund", quote["amount"], self.method), name)
		return frappe.get_doc("POS Invoice", name)

	def test_pack_scan_preserves_price_and_base_quantity(self):
		frappe.db.set_single_value("Stock Settings", "allow_negative_stock", 0)
		self.make_item(price=12)
		barcode = uuid4().hex
		self.item.append("uoms", {"uom": "Box", "conversion_factor": 6})
		self.item.append("barcodes", {"barcode": barcode, "uom": "Box"})
		self.item.save()
		price = self.product.resolve_price(self.shift.store, self.ctx["order_type"], self.ctx["brand"])
		frappe.get_doc(
			{
				"doctype": "Item Price",
				"item_code": self.item.name,
				"price_list": price["price_list"],
				"uom": "Box",
				"price_list_rate": 65,
			}
		).insert()
		self.receive(6)
		match = inventory.scan(barcode, **self.ctx)
		self.assertEqual((match["config"]["factor"], match["config"]["price"]), (6, 65))
		doc = self.sale(self.cart(uom="Box"))
		self.assertEqual((doc.items[0].qty, doc.items[0].rate, doc.items[0].stock_qty), (1, 65, 6))
		self.assertEqual(self.movement(doc), -6)
		second = self.sale(self.cart(uom="Box"))
		self.assertEqual(self.movement(second), -6)
		self.assertEqual(frappe.db.get_single_value("Stock Settings", "allow_negative_stock"), 0)

	def test_fractional_weight_and_partial_linked_return(self):
		self.make_item("Kg", 120)
		self.item.append("barcodes", {"barcode": "00139", "uom": "Kg"})
		self.item.save()
		self.receive(2)
		profile = frappe.get_cached_doc("POS Profile", self.shift.pos_profile)
		profile.rms_scale_mask = "21IIIIIWWWWW"
		profile.rms_scale_decimals = 3
		match = inventory.scan("210013900735", **self.ctx)
		doc = self.sale(self.cart(match["qty"], uom="Kg"))
		self.assertEqual((doc.items[0].amount, self.movement(doc)), (88.2, -0.735))
		reason = frappe.get_doc(
			{
				"doctype": "POS Action Reason",
				"reason": "Inventory test " + uuid4().hex[:8],
				"enabled": 1,
				"applies_to": "Return",
			}
		).insert()
		args = {
			"source_pos_invoice": doc.name,
			"items": [{"source_pos_invoice_item": doc.items[0].name, "qty": 0.235}],
			"action_reason": reason.name,
		}
		plan = pos.preview_pos_return(**args)
		result = pos.request_pos_return(**args, payments=plan["payments"], request_id=str(uuid4()))
		self.assertEqual(result["status"], "Approved")
		self.assertAlmostEqual(
			frappe.db.get_value(
				"Bin", {"item_code": self.item.name, "warehouse": self.warehouse}, "actual_qty"
			),
			1.5,
		)

	def test_price_label_rejects_changed_rate_or_quantity(self):
		self.make_item("Kg", 120)
		self.item.append("barcodes", dict(barcode="00139", uom="Kg"))
		self.item.save()
		profile = frappe.get_cached_doc("POS Profile", self.shift.pos_profile)
		profile.db_set({"rms_scale_mask":"21IIIIIPPPPP","rms_scale_decimals":2})
		frappe.clear_document_cache("POS Profile", profile.name)
		code = "210013908820"
		match = inventory.scan(code, **self.ctx)
		self.assertTrue(match["config"]["priceLabel"])
		cart = self.cart(match["qty"], uom="Kg", priceLabel=True, barcode=code)
		self.assertEqual(retail_invoice.quote(cart)["subtotal"], 88.2)
		cart["lines"][0]["qty"] = 1
		with self.assertRaisesRegex(frappe.ValidationError, "scale label differs"):
			retail_invoice.quote(cart)

	def test_depleted_expired_batch_refund_and_sale_rejection(self):
		self.make_item()
		self.item.has_batch_no = 1
		self.item.save()
		lot = frappe.get_doc(
			{"doctype": "Batch", "batch_id": "TEST-" + uuid4().hex[:8], "item": self.item.name}
		).insert()
		self.receive(2, batch_no=lot.name)
		self.assertEqual(self.movement(self.sale(self.cart(2, batch=lot.name))), -2)
		lot.db_set("expiry_date", add_days(today(), -2))
		self.assertEqual(inventory.batch_options(self.item.name, self.warehouse), [])
		self.assertIn(
			lot.name,
			[
				row["name"]
				for row in inventory.details(self.product.name, **self.ctx, returning=1)["batches"]
			],
		)
		self.assertEqual(self.movement(self.refund(batch=lot.name)), 1)
		with self.assertRaises(frappe.ValidationError):
			self.sale(self.cart(batch=lot.name))

	def test_batch_price_and_quantity_are_specific_to_selected_lot(self):
		self.make_item()
		self.item.has_batch_no = 1
		self.item.save()
		lots = []
		for days, qty in [(10, 4), (3, 1)]:
			lot = frappe.get_doc(
				{"doctype": "Batch", "batch_id": "TEST-" + uuid4().hex[:8], "item": self.item.name}
			).insert()
			lot.db_set("expiry_date", add_days(today(), days))
			self.receive(qty, batch_no=lot.name)
			lots.append(lot.name)
		early = lots[1]
		self.assertEqual(
			[b["name"] for b in inventory.batch_options(self.item.name, self.warehouse)],
			list(reversed(lots)),
		)
		price_list = self.product.resolve_price(
			self.ctx["store"], self.ctx["order_type"], self.ctx["brand"]
		)["price_list"]
		frappe.get_doc(
			{
				"doctype": "Item Price",
				"item_code": self.item.name,
				"uom": self.item.stock_uom,
				"price_list": price_list,
				"price_list_rate": 24,
				"batch_no": early,
			}
		).insert()
		profile = frappe.get_cached_doc("POS Profile", self.shift.pos_profile)
		profile.rms_scan_tracking = 1
		match = inventory.scan(early, **self.ctx)
		self.assertEqual((match["batch"], match["config"]["price"]), (early, 24))
		with self.assertRaisesRegex(frappe.ValidationError, "Batch"):
			self.sale(self.cart(2, batch=early))
		doc = self.sale(self.cart(batch=early))
		self.assertEqual(doc.items[0].rate, 24)
		self.assertEqual(pos.get_returnable_sale_items(doc.name)[0].batches, [early])

	def test_delivered_serial_return_and_stale_hold(self):
		self.make_item()
		self.item.has_serial_no = 1
		self.item.serial_no_series = "RMS-TEST-SER-.#####"
		self.item.save()
		self.receive(1)
		serial = frappe.db.get_value(
			"Serial No", {"item_code": self.item.name, "warehouse": self.warehouse}, "name"
		)
		profile = frappe.get_cached_doc("POS Profile", self.shift.pos_profile)
		profile.rms_scan_tracking = 1
		self.assertEqual(inventory.scan(serial, **self.ctx)["serial"], serial)
		draft = retail_invoice.save(self.cart(serial=serial))
		doc = self.sale(self.cart(serial=serial))
		self.assertEqual(self.movement(doc), -1)
		self.assertEqual(pos.get_returnable_sale_items(doc.name)[0].serials, [serial])
		resumed = retail_invoice.load(draft["name"])
		self.assertIn("stock_warning", resumed)
		with self.assertRaises(frappe.ValidationError):
			self.sale(resumed)
		self.assertEqual(self.movement(self.refund(serial=serial)), 1)
		self.assertEqual(frappe.db.get_value("Serial No", serial, "warehouse"), self.warehouse)
		with self.assertRaises(frappe.ValidationError):
			retail_return.preview(self.cart(serial=serial))

	def test_creation_requires_pos_user_grant(self):
		frappe.db.set_value(
			"POS User", pos.get_active_pos_user("Administrator"), "can_create_retail_items", 0
		)
		with self.assertRaises(frappe.PermissionError):
			self.make_item()
