"""Real ERPNext document, ledger, and permission tests against the seeded test register."""

import unittest
from uuid import uuid4

import frappe
from frappe.utils import nowdate

from rms.api import pos, retail_documents as documents
from rms.api.retail_credit import shift_receipts


class TestRetailDocuments(unittest.TestCase):
	def setUp(self):
		if not frappe.conf.get("allow_tests"):
			self.skipTest("Requires an isolated test site")
		user = frappe.session.user
		frappe.set_user("Administrator")
		self.addCleanup(frappe.set_user, user)
		self.addCleanup(frappe.db.rollback)
		self.store = "Retail Demo Store"
		self.session = pos.get_user_session(self.store)
		if not self.session or self.session.status != "Open":
			self.skipTest("Requires an open retail demo shift")
		self.profile = pos.get_active_pos_user(frappe.session.user)
		frappe.db.set_value("POS User", self.profile, {"can_use_retail_documents": 1, "can_payout": 1})
		self.customer = frappe.get_cached_value("POS Profile", self.session.pos_profile, "customer")
		self.item = frappe.get_doc(
			dict(
				doctype="Item",
				item_code="F-" + uuid4().hex[:8],
				item_name="Register document test",
				item_group="Products",
				stock_uom="Nos",
				is_stock_item=1,
				is_sales_item=1,
				is_purchase_item=1,
			)
		).insert()
		self.tender = next(
			r.mode_of_payment
			for r in self.session.payments
			if frappe.get_cached_value("Mode of Payment", r.mode_of_payment, "type") == "Cash"
		)

	def draft(self, kind, party, qty=5):
		args = dict(
			store=self.store,
			kind=kind,
			party=party,
			items=[dict(item_code=self.item.name, qty=qty)],
			date=nowdate(),
			request_id=str(uuid4()),
		)
		name = documents.create(**args)
		self.assertEqual(documents.create(**args), name)
		with self.assertRaises(frappe.ValidationError):
			documents.create(**dict(args, items=[dict(item_code=self.item.name, qty=qty + 1)]))
		doc = frappe.get_doc(kind, name)
		doc.items[0].rate = 10
		doc.save()
		modified = str(doc.modified)
		with self.assertRaises(frappe.ValidationError):
			documents.submit(self.store, kind, name, "stale")
		self.assertEqual(documents.submit(self.store, kind, name, modified), name)
		self.assertEqual(documents.submit(self.store, kind, name, modified), name)
		return doc.reload()

	def convert(self, doc, target):
		args = dict(
			store=self.store,
			source_type=doc.doctype,
			source_name=doc.name,
			target=target,
			request_id=str(uuid4()),
			tender=self.tender,
		)
		name = documents.convert(**args)
		self.assertEqual(documents.convert(**args), name)
		self.assertEqual(documents.convert(**dict(args, request_id=str(uuid4()))), name)
		return frappe.get_doc(target, name)

	def test_partial_delivery_linked_billing_and_order_advance(self):
		supplier = frappe.get_doc(
			dict(
				doctype="Supplier",
				supplier_name="Retail Test " + uuid4().hex[:8],
				supplier_group="Local",
				supplier_type="Company",
			)
		).insert()
		receipt = self.convert(self.draft("Purchase Order", supplier.name), "Purchase Receipt")
		receipt.submit()
		quote = self.draft("Quotation", self.customer)
		order = self.convert(quote, "Sales Order")
		order.submit()
		advance = self.convert(order, "Payment Entry")
		advance.submit()
		self.assertEqual(advance.references[0].reference_name, order.name)
		self.assertTrue(
			any(r.name == advance.name and r.amount > 0 for r in shift_receipts(self.session.name))
		)
		delivery = self.convert(order, "Delivery Note")
		delivery.items[0].qty = 2
		delivery.save()
		delivery.submit()
		order.reload()
		self.assertEqual(order.items[0].delivered_qty, 2)
		self.assertEqual(self.convert(order, "Delivery Note").items[0].qty, 3)
		invoice = self.convert(delivery, "Sales Invoice")
		self.assertEqual(invoice.items[0].dn_detail, delivery.items[0].name)
		invoice.update_stock = 1
		with self.assertRaises(frappe.ValidationError):
			documents.validate_document(invoice)
		invoice.update_stock = 0
		invoice.submit()
		self.assertTrue(frappe.db.exists("Stock Ledger Entry", {"voucher_no": delivery.name}))
		self.assertFalse(frappe.db.exists("Stock Ledger Entry", {"voucher_no": invoice.name}))

	def test_supplier_receipt_invoice_and_allocated_payment(self):
		supplier = frappe.get_doc(
			dict(
				doctype="Supplier",
				supplier_name="Retail Test " + uuid4().hex[:8],
				supplier_group="Local",
				supplier_type="Company",
			)
		).insert()
		order = self.draft("Purchase Order", supplier.name)
		receipt = self.convert(order, "Purchase Receipt")
		receipt.submit()
		invoice = self.convert(receipt, "Purchase Invoice")
		invoice.submit()
		self.assertFalse(frappe.db.exists("Stock Ledger Entry", {"voucher_no": invoice.name}))
		payment = self.convert(invoice, "Payment Entry")
		payment.submit()
		self.assertEqual(payment.references[0].reference_name, invoice.name)
		self.assertEqual(payment.references[0].allocated_amount, invoice.grand_total)
		invoice.reload()
		self.assertEqual(invoice.outstanding_amount, 0)
		self.assertTrue(
			any(r.name == payment.name and r.amount < 0 for r in shift_receipts(self.session.name))
		)

	def test_quotation_invoice_lineage_and_permissions(self):
		quote = self.draft("Quotation", self.customer)
		invoice = self.convert(quote, "Sales Invoice")
		self.assertEqual(invoice.items[0].rms_quotation_item, quote.items[0].name)
		invoice.customer = "Other party"
		with self.assertRaises(frappe.ValidationError):
			documents.validate_document(invoice)
		invoice.customer = self.customer
		invoice.items[0].qty = 2
		invoice.save()
		invoice.submit()
		order = self.convert(quote, "Sales Order")
		self.assertEqual(order.items[0].qty, 3)
		order.submit()
		with self.assertRaises(frappe.ValidationError):
			self.convert(quote, "Sales Order")
		frappe.db.set_value("POS User", self.profile, "can_use_retail_documents", 0)
		with self.assertRaises(frappe.PermissionError):
			documents.workspace(self.store)

	def test_invoice_metadata_saved_through_checkout(self):
		from rms.api import retail_invoice
		from rms.pos_rounding import round_pos_payable

		store = frappe.get_doc("Store", self.store)
		store.db_set("rms_invoice_detail_labels", "Register code")
		frappe.clear_document_cache("Store", self.store)
		cart = dict(
			client_id=str(uuid4()),
			store=self.store,
			brand="Retail Demo",
			order_type="Demo Counter Sale",
			customer=self.customer,
			lines=[dict(key="water", product="Demo Bottled Water", qty=1)],
			invoice_details=dict(
				po_no="PO-CUST-1",
				po_date=nowdate(),
				posting_date=nowdate(),
				reference="AUTH-15",
				extra={"Register code": "Z9"},
			),
		)
		total = float(round_pos_payable(retail_invoice.quote(cart)["total"]))
		result = retail_invoice.save(
			cart, [dict(mode_of_payment=self.tender, amount=total)], expected_total=total
		)
		doc = frappe.get_doc("POS Invoice", result["pos_invoice"])
		self.assertEqual(doc.po_no, "PO-CUST-1")
		self.assertEqual(str(doc.po_date), nowdate())
		self.assertEqual(doc.rms_authorization_reference, "AUTH-15")
		self.assertEqual(frappe.parse_json(doc.rms_transaction_metadata), {"Register code": "Z9"})

	def test_quotation_pricing_and_zero_price_confirmation(self):
		from rms.api import retail_invoice

		brand, order_type = "Retail Demo", "Demo Counter Sale"
		item = frappe.get_cached_value("Selling Product", "Demo Bottled Water", "item")
		items = [dict(item_code=item, qty=2)]
		cart = dict(
			store=self.store,
			brand=brand,
			order_type=order_type,
			customer=self.customer,
			lines=[dict(key="water", product="Demo Bottled Water", qty=2)],
		)
		expected = retail_invoice.quote(cart)
		name = documents.create(
			self.store, "Quotation", self.customer, items, nowdate(), str(uuid4()), brand, order_type
		)
		quote = frappe.get_doc("Quotation", name)
		self.assertEqual(quote.items[0].rate, expected["lines"][0]["rate"])
		self.assertEqual(quote.grand_total, expected["total"])
		documents.submit(self.store, "Quotation", name, str(quote.modified))
		order = self.convert(quote.reload(), "Sales Order")
		self.assertEqual(order.items[0].rate, quote.items[0].rate)
		self.assertEqual(order.grand_total, quote.grand_total)
		name = documents.create(
			self.store,
			"Quotation",
			self.customer,
			[dict(item_code=self.item.name, qty=1)],
			nowdate(),
			str(uuid4()),
			brand,
			order_type,
		)
		zero = frappe.get_doc("Quotation", name)
		self.assertEqual(zero.items[0].rate, 0)
		with self.assertRaisesRegex(frappe.ValidationError, "zero-priced"):
			documents.submit(self.store, "Quotation", name, str(zero.modified))
		documents.submit(self.store, "Quotation", name, str(zero.modified), 1)

	def test_previous_shift_day_uses_original_price_and_posting_date(self):
		from frappe.utils import add_days
		from rms.api import retail_invoice
		from rms.pos_rounding import round_pos_payable

		yesterday = str(add_days(nowdate(), -1))
		self.session.db_set("opened_at", yesterday + " 08:00:00")
		product = frappe.get_doc("Selling Product", "Demo Bottled Water")
		price = product.resolve_price(self.store, "Demo Counter Sale", "Retail Demo")
		item_price = frappe.db.get_value(
			"Item Price", {"item_code": product.item, "price_list": price["price_list"], "uom": product.uom}
		)
		frappe.db.set_value(
			"Item Price",
			item_price,
			{"price_list_rate": 21, "valid_from": yesterday, "valid_upto": yesterday},
		)
		cart = dict(
			client_id=str(uuid4()),
			store=self.store,
			brand="Retail Demo",
			order_type="Demo Counter Sale",
			customer=self.customer,
			lines=[dict(key="water", product=product.name, qty=1)],
			invoice_details=dict(posting_date=yesterday),
		)
		q = retail_invoice.quote(cart)
		self.assertEqual(q["lines"][0]["rate"], 21)
		due = float(round_pos_payable(q["total"]))
		sale = retail_invoice.save(
			cart, [{"mode_of_payment": self.tender, "amount": due}], expected_total=due
		)
		doc = frappe.get_doc("POS Invoice", sale["pos_invoice"])
		self.assertEqual(str(doc.posting_date), yesterday)
		self.assertEqual(doc.items[0].rate, 21)

	def test_native_submit_by_assigned_sales_user(self):
		draft = documents.create(
			self.store,
			"Quotation",
			self.customer,
			[dict(item_code=self.item.name, qty=2)],
			nowdate(),
			str(uuid4()),
		)
		email = f"retail-{uuid4().hex[:8]}@example.invalid"
		frappe.get_doc(
			dict(
				doctype="User",
				email=email,
				first_name="Retail Test",
				send_welcome_email=0,
				roles=[
					dict(role="Sales Manager"),
					dict(role="Sales User"),
					dict(role="Stock User"),
					dict(role="POS Cashier"),
				],
			)
		).insert()
		profile = frappe.get_doc(
			dict(doctype="POS User", user=email, enabled=1, stores=[dict(store=self.store)])
		).insert()
		frappe.db.set_value("POS User", profile.name, "can_use_retail_documents", 1)
		frappe.set_user(email)
		self.assertFalse(frappe.has_permission("Purchase Invoice", "submit"))
		doc = frappe.get_doc("Quotation", draft)
		doc.submit()
		self.assertEqual(doc.docstatus, 1)
