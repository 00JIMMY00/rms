"""Real ERPNext document, ledger, and permission tests against the seeded test register."""

import unittest
from uuid import uuid4

import frappe
from frappe.utils import nowdate

from rms.api import pos, retail_documents as documents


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

	def test_purchasing_scope_and_request(self):
		kinds = documents.workspace(self.store)["types"]
		self.assertEqual(set(kinds), {"Material Request", "Purchase Invoice"})
		args = dict(store=self.store, party="", items=[dict(item_code=self.item.name, qty=3)],
			date=nowdate(), request_id=str(uuid4()))
		for kind in ("Quotation", "Sales Order", "Purchase Order", "Purchase Receipt", "Payment Entry"):
			with self.subTest(kind=kind), self.assertRaises(frappe.ValidationError):
				documents.create(kind=kind, **args)
		name = documents.create(kind="Material Request", **args)
		self.assertEqual(documents.create(kind="Material Request", **args), name)
		request = frappe.get_doc("Material Request", name)
		self.assertEqual(request.material_request_type, "Purchase")
		self.assertEqual(request.items[0].qty, 3)
		self.assertEqual(request.docstatus, 1)
		frappe.db.set_value("POS User", self.profile, "can_use_retail_documents", 0)
		with self.assertRaises(frappe.PermissionError):
			documents.workspace(self.store)

	def test_failed_request_submission_leaves_no_draft(self):
		from unittest.mock import patch

		from frappe.model.base_document import get_controller

		request_id = str(uuid4())
		args = dict(store=self.store, kind="Material Request", items=[dict(item_code=self.item.name, qty=1)],
			date=nowdate(), request_id=request_id)
		key = f"{self.session.name}:{request_id.replace('-', '')}"
		with patch.object(get_controller("Material Request"), "submit", side_effect=frappe.ValidationError):
			with self.assertRaises(frappe.ValidationError):
				documents.create(**args)
		self.assertFalse(frappe.db.exists("Material Request", {"rms_document_key": key}))
		name = documents.create(**args)
		self.assertEqual(frappe.db.get_value("Material Request", name, "docstatus"), 1)

	def test_supplier_dropdown_creates_and_pages_active_suppliers(self):
		from unittest.mock import patch

		group = documents.supplier_groups(self.store)[0]
		prefix = "Register supplier " + uuid4().hex[:8]
		first, second, disabled = [documents.create_supplier(self.store, prefix + suffix, group, "Company")
			for suffix in (" A", " B", " C")]
		frappe.db.set_value("Supplier", disabled["name"], "disabled", 1)
		with patch.object(documents, "SUPPLIER_PAGE_SIZE", 1):
			self.assertEqual(documents.suppliers(self.store, prefix), dict(rows=[first], has_more=True))
			self.assertEqual(documents.suppliers(self.store, prefix, start=1), dict(rows=[second], has_more=False))

	def test_direct_purchase_posts_stock_and_payable(self):
		supplier = frappe.get_doc(dict(doctype="Supplier", supplier_name="Purchase QA " + uuid4().hex[:8],
			supplier_group=frappe.db.get_value("Supplier Group", {"is_group": 0}),
			supplier_type="Company")).insert()
		args = dict(store=self.store, kind="Purchase Invoice", party=supplier.name,
			items=[dict(item_code=self.item.name, qty=3, rate=12.75)], date=nowdate(), request_id=str(uuid4()))
		name = documents.create(**args)
		self.assertEqual(documents.create(**args), name)
		rows = documents.workspace(self.store, "Purchase Invoice", name)["rows"]
		self.assertEqual([(r.name,r.party) for r in rows], [(name,supplier.name)])
		invoice = frappe.get_doc("Purchase Invoice", name)
		documents.submit(self.store, invoice.doctype, name, str(invoice.modified))
		invoice.reload()
		self.assertEqual(invoice.items[0].rate,12.75)
		self.assertEqual(invoice.outstanding_amount,invoice.rounded_total or invoice.grand_total)
		self.assertGreater(invoice.outstanding_amount,0)
		self.assertFalse(invoice.items[0].purchase_order)
		self.assertEqual(frappe.db.get_value("Stock Ledger Entry", {"voucher_no":name,"item_code":self.item.name},
			"actual_qty"),3)
		self.assertTrue(frappe.db.exists("GL Entry", {"voucher_type":"Purchase Invoice", "voucher_no":name,
			"party":supplier.name, "credit":[">",0]}))

	def test_purchase_request_direct_partial_invoice(self):
		from rms.api.retail_request_invoice import preview

		request = frappe.get_doc("Material Request", documents.create(self.store, "Material Request",
			items=[dict(item_code=self.item.name, qty=4)], date=nowdate(), request_id=str(uuid4())))
		row = preview(self.store, request.name)[0]
		supplier = frappe.get_doc(dict(doctype="Supplier", supplier_name="POS vendor " + uuid4().hex[:8],
			supplier_group=frappe.db.get_value("Supplier Group", {"is_group": 0}), supplier_type="Company")).insert()
		args = dict(store=self.store, source_type=request.doctype, source_name=request.name, target="Purchase Invoice",
			request_id=str(uuid4()), supplier=supplier.name,
			items=[dict(material_request_item=row.material_request_item, qty=2, rate=9)])
		name = documents.convert(**args)
		self.assertEqual(documents.convert(**args), name)
		with self.assertRaises(frappe.ValidationError):
			documents.convert(**{**args, "request_id": str(uuid4()), "items": [{**args["items"][0], "rate": 10}]})
		invoice = frappe.get_doc("Purchase Invoice", name)
		self.assertEqual(invoice.items[0].rate, 9)
		self.assertEqual(invoice.items[0].material_request, request.name)
		self.assertFalse(invoice.items[0].purchase_order)
		documents.submit(self.store, invoice.doctype, name, str(invoice.modified))
		self.assertEqual(preview(self.store, request.name)[0].qty, 2)
		with self.assertRaises(frappe.ValidationError):
			documents.convert(**{**args, "request_id": str(uuid4()), "items": [{**args["items"][0], "qty": 3}]})
		second = frappe.get_doc("Purchase Invoice", documents.convert(**{**args, "request_id": str(uuid4())}))
		documents.submit(self.store, second.doctype, second.name, str(second.modified))
		self.assertEqual(preview(self.store, request.name), [])

	def bank_tender(self):
		return next(
			row.mode_of_payment for row in self.session.payments
			if frappe.get_cached_value("Mode of Payment", row.mode_of_payment, "type") == "Bank"
		)

	def purchase_args(self):
		supplier = frappe.get_doc({
			"doctype": "Supplier",
			"supplier_name": "Receiving QA " + uuid4().hex[:8],
			"supplier_group": frappe.db.get_value("Supplier Group", {"is_group": 0}),
			"supplier_type": "Company",
		}).insert()
		return {
			"store": self.store,
			"party": supplier.name,
			"date": nowdate(),
			"items": [{"item_code": self.item.name, "qty": 4, "rate": 300}],
		}

	def test_split_purchase_one_post_and_retry(self):
		from rms.api.retail_credit import shift_receipts

		args = self.purchase_args()
		quote = documents.purchase_quote(**args)
		self.assertFalse(frappe.db.exists("Purchase Invoice", {"supplier": args["party"]}))
		bank = self.bank_tender()
		payments = [
			{"mode_of_payment": self.tender, "amount": 500},
			{"mode_of_payment": bank, "amount": 300, "reference": "Transfer QA"},
		]
		args.update(payments=payments, request_id=str(uuid4()), expected_total=quote["total"])
		name = documents.post_purchase(**args)
		self.assertEqual(documents.post_purchase(**args), name)
		invoice = frappe.get_doc("Purchase Invoice", name)
		self.assertEqual(invoice.docstatus, 1)
		self.assertEqual(invoice.outstanding_amount, quote["total"] - 800)
		self.assertEqual(frappe.db.count("Stock Ledger Entry", {"voucher_no": name}), 1)
		self.assertEqual(frappe.db.get_value("Stock Ledger Entry", {"voucher_no": name}, "actual_qty"), 4)
		references = frappe.get_all(
			"Payment Entry Reference", filters={"reference_doctype": "Purchase Invoice", "reference_name": name, "docstatus": 1},
			fields=["parent", "allocated_amount"],
		)
		self.assertEqual(len(references), 2)
		self.assertEqual(sorted(row.allocated_amount for row in references), [300, 500])
		entry_names = {row.parent for row in references}
		movements = {r.mode_of_payment: r.amount for r in shift_receipts(self.session.name) if r.name in entry_names}
		self.assertEqual(movements, {self.tender: -500, bank: -300})
		with self.assertRaises(frappe.ValidationError):
			documents.post_purchase(**dict(args, payments=[{"mode_of_payment": self.tender, "amount": 500}]))
		self.assertEqual(frappe.db.count("Purchase Invoice", {"supplier": invoice.supplier}), 1)

	def test_overpaid_purchase_rejected_and_unpaid_request_can_post(self):
		from rms.api.retail_request_invoice import preview

		args = self.purchase_args()
		request = frappe.get_doc("Material Request", documents.create(
			self.store, "Material Request", items=args["items"], date=nowdate(), request_id=str(uuid4())
		))
		args["source_name"] = request.name
		args["items"][0]["material_request_item"] = preview(self.store, request.name)[0].material_request_item
		total = documents.purchase_quote(**args)["total"]
		args.update(request_id=str(uuid4()), expected_total=total)
		with self.assertRaises(frappe.ValidationError):
			documents.post_purchase(**args, payments=[{"mode_of_payment": self.tender, "amount": total + 1}])
		self.assertFalse(frappe.db.exists("Purchase Invoice", {"supplier": args["party"], "docstatus": 1}))
		args["request_id"] = str(uuid4())
		name = documents.post_purchase(**args, payments=[])
		invoice = frappe.get_doc("Purchase Invoice", name)
		self.assertEqual(invoice.docstatus, 1)
		self.assertEqual(invoice.outstanding_amount, total)
		self.assertEqual(invoice.items[0].material_request, request.name)
		self.assertFalse(preview(self.store, request.name))

	def test_scan_purchasing_pack_unit(self):
		self.item.append("uoms", {"uom": "Box", "conversion_factor": 6})
		code = uuid4().hex
		self.item.append("barcodes", {"barcode": code, "uom": "Box"})
		self.item.save()
		hit, = documents.lookup(self.store, "Item", code)
		self.assertEqual((hit.name, hit.uom, hit.barcode), (self.item.name, "Box", code))
		request = documents.create(self.store, "Material Request", items=[
			{"item_code": hit.name, "qty": 2, "uom": hit.uom}
		], request_id=str(uuid4()))
		self.assertEqual(frappe.get_doc("Material Request", request).items[0].stock_qty, 12)

	def test_failed_second_payment_rolls_back_stock_and_first_payment(self):
		from unittest.mock import patch
		from erpnext.accounts.doctype.payment_entry.payment_entry import PaymentEntry

		args = self.purchase_args()
		bank = self.bank_tender()
		args.update(
			expected_total=documents.purchase_quote(**args)["total"],
			request_id=str(uuid4()),
			payments=[
				{"mode_of_payment": self.tender, "amount": 50},
				{"mode_of_payment": bank, "amount": 25, "reference": "Transfer QA"},
			],
		)
		submitted = []
		native_submit = PaymentEntry.submit

		def fail_second(entry):
			if submitted:
				raise frappe.ValidationError("second payout rejected")
			result = native_submit(entry)
			submitted.append(entry.name)
			return result

		with patch.object(PaymentEntry, "submit", fail_second), self.assertRaisesRegex(
			frappe.ValidationError, "second payout rejected"
		):
			documents.post_purchase(**args)
		self.assertEqual(len(submitted), 1)
		self.assertFalse(frappe.db.exists("Payment Entry", submitted[0]))
		self.assertFalse(frappe.db.exists("Purchase Invoice", {"supplier": args["party"]}))
		self.assertFalse(frappe.db.exists("Stock Ledger Entry", {"item_code": self.item.name}))
		name = documents.post_purchase(**args)
		self.assertEqual(frappe.db.get_value("Purchase Invoice", name, "outstanding_amount"), args["expected_total"] - 75)

	def test_bank_reference_and_cashier_payout_access(self):
		args = self.purchase_args()
		bank = self.bank_tender()
		total = documents.purchase_quote(**args)["total"]
		args.update(expected_total=total, request_id=str(uuid4()))
		with self.assertRaises(frappe.ValidationError):
			documents.post_purchase(**args, payments=[{"mode_of_payment": bank, "amount": total}])
		frappe.db.set_value("POS User", self.profile, "can_payout", 0)
		with self.assertRaises(frappe.PermissionError):
			documents.post_purchase(**args, payments=[{"mode_of_payment": self.tender, "amount": total}])
		self.assertFalse(frappe.db.exists("Purchase Invoice", {"supplier": args["party"], "docstatus": 1}))
		frappe.db.set_value("POS User", self.profile, "can_payout", 1)
		name = documents.post_purchase(**args, payments=[{"mode_of_payment": self.tender, "amount": total}])
		self.assertEqual(frappe.db.get_value("Purchase Invoice", name, "outstanding_amount"), 0)

	def test_resume_saved_purchase_with_payment(self):
		args = self.purchase_args()
		name = documents.create(**args, kind="Purchase Invoice", request_id=str(uuid4()))
		doc = frappe.get_doc("Purchase Invoice", name)
		self.assertFalse(frappe.db.exists("Stock Ledger Entry", {"voucher_no": name}))
		post = dict(
			store=self.store, kind=doc.doctype, name=name, modified=str(doc.modified),
			expected_total=doc.rounded_total or doc.grand_total, request_id=str(uuid4()),
			payments=[{"mode_of_payment": self.tender, "amount": 240}],
		)
		with self.assertRaises(frappe.ValidationError):
			documents.submit(**dict(post, modified="stale"))
		self.assertEqual(doc.reload().docstatus, 0)
		self.assertEqual(documents.submit(**post), name)
		self.assertEqual(documents.submit(**post), name)
		self.assertEqual(doc.reload().outstanding_amount, post["expected_total"] - 240)
		self.assertEqual(frappe.db.count("Payment Entry", {"rms_source_type": doc.doctype, "rms_source_name": name}), 1)

	def test_purchase_methods_follow_cashier_and_open_drawer(self):
		args = self.purchase_args()
		args.update(expected_total=documents.purchase_quote(**args)["total"], request_id=str(uuid4()))
		bank = self.bank_tender()
		self.assertIn(bank, documents.workspace(self.store)["tenders"])
		profile = frappe.get_doc("POS User", self.profile)
		profile.append("purchase_payment_methods", {"mode_of_payment": self.tender}).db_insert()
		workspace = documents.workspace(self.store)
		self.assertEqual(workspace["tenders"], [self.tender])
		self.assertNotIn(bank, workspace["bank_tenders"])
		with self.assertRaises(frappe.ValidationError):
			documents.post_purchase(**args, payments=[{"mode_of_payment": bank, "amount": 10, "reference": "QA"}])
		# A cashier grant cannot add a tender absent from the active drawer.
		row = next(p for p in self.session.payments if p.mode_of_payment == self.tender)
		frappe.db.delete(row.doctype, {"name": row.name})
		self.assertFalse(documents.workspace(self.store)["tenders"])
		with self.assertRaises(frappe.ValidationError):
			documents.post_purchase(**args, payments=[{"mode_of_payment": self.tender, "amount": 10}])

	def test_invoice_history_search_and_pagination(self):
		from unittest.mock import patch

		args = self.purchase_args()
		reference = "PAPER-" + uuid4().hex[:8]
		invoices = [
			documents.create(kind="Purchase Invoice", reference=reference + suffix, request_id=str(uuid4()), **args)
			for suffix in ("A", "B")
		]
		with patch.object(documents, "HISTORY_PAGE_SIZE", 1):
			first = documents.workspace(self.store, "Purchase Invoice", reference)
			second = documents.workspace(self.store, "Purchase Invoice", reference, start=1)
		self.assertTrue(first["has_more"])
		self.assertFalse(second["has_more"])
		rows = first["rows"] + second["rows"]
		self.assertEqual({row.name for row in rows}, set(invoices))
		self.assertEqual({row.bill_no for row in rows}, {reference + "A", reference + "B"})
