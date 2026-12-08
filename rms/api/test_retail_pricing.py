"""ERP pricing and currency regressions for the seeded Retail Demo Store."""

from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

import frappe
from frappe.utils import nowdate

from rms.api import (
	pos,
	retail_activity,
	retail_invoice,
	retail_pricing,
	retail_receipt,
	retail_register,
	retail_return,
)
from rms.pos_rounding import round_pos_payable


class TestSavedCheckoutReceipt(TestCase):
	def test_legacy_usb_retry_preserves_the_original_price_arguments(self):
		snapshot = dict(store="Shop", customer="Walk-in", brand="A", order_type="Sale", lines=[dict(key="tea", qty=1)],
			_pricing=dict(currency="EGP", conversion_rate=1, quote_hash="quoted"))
		# Hashes from the register before checkout references were stored on the invoice.
		for digest, unquoted in (
			("72cd8e400db821863004d2c0f5b8911c37c761b7639ac6daf502c4e8f9499ec1", True),
			("921da0035cb1560d8770ba521348ccff3333b6d191e2c5388aa9b3aa4c780e0e", False),
		):
			snapshot["_request_hash"] = digest
			retry = retail_invoice._saved_receipt_result(snapshot, 15, "Cash")
			self.assertTrue(retry["fast_payment"])
			self.assertEqual(bool(retry.get("unquoted")), unquoted)
			self.assertFalse(retail_invoice._saved_receipt_result(snapshot, 15, "Card")["fast_payment"])


class TestRetailPricing(TestCase):
	def setUp(self):
		if not frappe.conf.allow_tests or not frappe.db.exists("Selling Product", "Demo Bottled Water"):
			self.skipTest("Requires the retail demo test site")
		self.addCleanup(frappe.set_user, frappe.session.user)
		self.addCleanup(frappe.db.rollback)
		frappe.set_user("Administrator")
		self.store = "Retail Demo Store"
		if not pos.get_user_session(self.store):
			pos.open_session(self.store)
		self.session = retail_register.current_session(self.store)
		self.profile = frappe.get_doc("POS Profile", self.session.pos_profile)
		self.cash = next(
			p.mode_of_payment
			for p in self.profile.payments
			if frappe.get_cached_value("Mode of Payment", p.mode_of_payment, "type") == "Cash"
		)
		self.product = frappe.get_doc("Selling Product", "Demo Bottled Water")
		self.cart = dict(
			store=self.store,
			brand="Retail Demo",
			order_type="Demo Counter Sale",
			client_id=str(uuid4()),
			lines=[dict(key="water", product=self.product.name, qty=5)],
		)

	def test_cashier_selected_selling_price_list(self):
		prices = frappe.get_doc(dict(
			doctype="Price List", price_list_name="Register " + uuid4().hex[:8],
			currency=self.profile.currency, selling=1, enabled=1,
		)).insert()
		self.assertIn(prices.name, [r.name for r in retail_pricing.selling_lists(self.store)])
		cart = dict(self.cart, price_list=prices.name)
		with self.assertRaisesRegex(frappe.ValidationError, "No price for"):
			retail_invoice.quote(cart)
		frappe.get_doc(dict(
			doctype="Item Price", price_list=prices.name, price_list_rate=47,
			item_code=self.product.item, uom=self.product.uom, valid_from=nowdate(),
		)).insert()
		quote = retail_invoice.quote(cart)
		self.assertEqual((quote["price_list"], quote["lines"][0]["rate"]), (prices.name, 47))
		held = retail_invoice.save(cart)
		self.assertEqual(retail_invoice.load(held["name"])["price_list"], prices.name)
		self.assertEqual(frappe.db.get_value("POS Invoice", held["name"], "selling_price_list"), prices.name)
		frappe.db.set_value("Price List", prices.name, "enabled", 0)
		with self.assertRaisesRegex(frappe.ValidationError, "Select an available"):
			retail_invoice.quote(cart)

	def test_fast_local_checkout_prepares_receipt_before_saving_and_reuses_invoice(self):
		from rms import receipt_format
		from rms.api import thermal_print

		with (
			patch.object(thermal_print, "settings", return_value=frappe._dict(local_usb=True)),
			patch.object(thermal_print, "after_payment") as server_print,
			patch.object(receipt_format, "snapshot", wraps=receipt_format.snapshot) as snapshot,
		):
			first = retail_invoice.prepare_checkout_receipt(self.cart, self.cash)
			self.assertEqual(snapshot.call_args.args[0].name, "")
			retry = retail_invoice.prepare_checkout_receipt(self.cart, self.cash)
			self.assertEqual(first["token"], retry["token"])
			self.assertEqual(first["local_receipt"]["format"], self.profile.print_format)
			self.assertTrue(first["local_receipt"]["bitmap"])
			self.assertFalse(frappe.db.exists("POS Invoice", {"rms_retail_key": self.cart["client_id"]}))
			self.assertFalse(frappe.db.exists("Print Dispatch Job", {"checkout_cart_key": self.cart["client_id"]}))
			arguments = dict(fast_payment_method=self.cash, print_receipt=False,
				expected_total=first["due"], expected_quote=first["quote"]["quote_hash"])
			result = retail_invoice.save(self.cart, **arguments)
			repeat = retail_invoice.save(self.cart, **arguments)
			recovered = retail_invoice.prepare_checkout_receipt(self.cart, self.cash)
			self.assertTrue(recovered["already_saved"])
			self.assertIs(recovered["fast_payment"], True)
		self.assertEqual(result["pos_invoice"], repeat["pos_invoice"])
		invoice = frappe.get_doc("POS Invoice", result["pos_invoice"])
		self.assertEqual(invoice.docstatus, 1)
		self.assertEqual(invoice.payments[0].mode_of_payment, self.cash)
		self.assertEqual(invoice.payments[0].amount, invoice.rounded_total)
		self.assertEqual(frappe.parse_json(invoice.rms_retail_cart)["_checkout_reference"], first["local_receipt"]["reference"])
		self.assertIsNone(result["print_job"])
		self.assertNotIn("local_receipt", result)
		server_print.assert_not_called()

	def _server_printer_settings(self):
		device = frappe.get_doc(dict(
			doctype="Network Printer Settings", rms_delivery_channel="Server CUPS",
			server_ip="127.0.0.1", port=631, printer_name="rms-checkout-test",
		)).insert(set_name=f"RMS Checkout Test {self.cart['client_id']}")
		return frappe._dict(rms_receipt_printer=device.name, local_usb=False)

	def test_print_first_receipt_exists_before_invoice_and_retries_reuse_it(self):
		from rms.api import thermal_print

		with patch.object(thermal_print, "settings", return_value=frappe._dict(local_usb=False)):
			browser = retail_invoice.prepare_checkout_receipt(self.cart, self.cash)
			self.assertNotIn(self.cart["client_id"], browser["html"])

		with patch.object(thermal_print, "settings", return_value=self._server_printer_settings()):
			first = retail_invoice.prepare_checkout_receipt(self.cart, self.cash)
			retry = retail_invoice.prepare_checkout_receipt(self.cart, self.cash)
			self.assertEqual(first["job"]["name"], retry["job"]["name"])
			self.assertFalse(frappe.db.exists("POS Invoice", {"rms_retail_key": self.cart["client_id"]}))
			job = frappe.get_doc("Print Dispatch Job", first["job"]["name"])
			self.assertNotIn("Pending invoice", job.snapshot)
			self.assertNotIn(self.cart["client_id"], frappe.parse_json(job.snapshot)["html"])
			self.assertEqual(job.checkout_cart_key, self.cart["client_id"])
			self.assertFalse(job.document_type)
			self.assertFalse(job.document_name)
			with self.assertRaisesRegex(frappe.ValidationError, "pricing changed"):
				retail_invoice.prepare_checkout_receipt(self.cart, self.cash, expected_quote="stale")
			with patch.object(thermal_print, "after_payment") as print_again:
				result = retail_invoice.save(self.cart, [dict(mode_of_payment=self.cash, amount=first["due"])],
					expected_total=first["due"], expected_quote=first["quote"]["quote_hash"], print_receipt=False)
				self.assertEqual(frappe.db.get_value("POS Invoice", result["pos_invoice"], "docstatus"), 1)
				recovered = retail_invoice.prepare_checkout_receipt(self.cart, self.cash)
				self.assertTrue(recovered["already_saved"])
				self.assertIs(recovered["fast_payment"], False)
				print_again.assert_not_called()

	def test_parallel_checkout_saves_while_the_receipt_is_queued(self):
		from rms import checkout_queue
		from rms.api import thermal_print

		with (
			patch.dict(frappe.conf, workers={checkout_queue.QUEUE: {}}),
			patch.object(thermal_print, "settings", return_value=self._server_printer_settings()),
			patch.object(thermal_print, "after_payment") as print_again,
		):
			request = retail_invoice.prepare_checkout_receipt(self.cart, self.cash, parallel=True)["checkout"]
			retry = retail_invoice.prepare_checkout_receipt(self.cart, self.cash, parallel=True)["checkout"]
			self.assertEqual(retry, request)
			self.assertEqual(request["status"], "Queued")
			self.assertEqual(request["job"]["status"], "Queued")
			with patch.object(thermal_print, "settings", return_value=frappe._dict(local_usb=True)):
				self.assertEqual(retail_invoice.prepare_checkout_receipt(self.cart, self.cash, parallel=True)["checkout"], request)
			with self.assertRaisesRegex(frappe.ValidationError, "already queued"):
				retail_invoice.save(self.cart, payments=[])

			# Model the worker's rollback without discarding the uncommitted test fixtures.
			savepoint = "parallel_checkout_save"
			frappe.db.savepoint(savepoint)
			rollback = frappe.db.rollback
			with (
				patch.object(retail_invoice, "save", side_effect=frappe.ValidationError("Save failed")),
				patch.object(frappe.db, "rollback", side_effect=lambda: rollback(save_point=savepoint)),
			):
				checkout_queue.save_invoice(request["name"])
			failed = checkout_queue.status(request["name"])
			self.assertEqual((failed["status"], failed["error"]), ("Failed", "Save failed"))
			with (
				patch.object(thermal_print, "settings", return_value=frappe._dict(local_usb=True)),
				self.assertRaisesRegex(frappe.ValidationError, "Check the earlier network receipt"),
			):
				retail_invoice.prepare_checkout_receipt(self.cart, self.cash, parallel=True)
			self.assertEqual(retail_invoice.prepare_checkout_receipt(self.cart, self.cash, parallel=True)["checkout"], request)

			checkout_queue.save_invoice(request["name"])
			finished = checkout_queue.status(request["name"])
			self.assertEqual(finished["status"], "Completed", finished.get("error"))
			self.assertEqual(finished["job"], request["job"])
			self.assertEqual(frappe.db.get_value("POS Invoice", finished["pos_invoice"], "docstatus"), 1)
			checkout_queue.save_invoice(request["name"])
			self.assertEqual(retail_invoice.prepare_checkout_receipt(self.cart, self.cash, parallel=True)["checkout"], finished)
			print_again.assert_not_called()

	def test_checkout_receipt_choices_and_retry(self):
		round_rule = frappe.db.get_value("Restaurant Brand", self.cart["brand"], "pos_rounding_method")
		with (
			patch("rms.api.thermal_print.settings", return_value=frappe._dict(local_usb=False)),
			patch("rms.api.thermal_print.after_payment", return_value={"status": "Queued"}) as receipt,
		):
			for options, requested in (({"print_receipt": False}, None), ({"print_receipt": True}, True), ({}, False)):
				with self.subTest(options=options):
					cart = dict(self.cart, client_id=str(uuid4()))
					quote = retail_invoice.quote(cart)
					due = float(round_pos_payable(quote["total"], round_rule))
					args = dict(
						payments=[dict(mode_of_payment=self.cash, amount=due)],
						expected_total=due, expected_currency=quote["currency"],
						expected_rate=quote["conversion_rate"], expected_quote=quote["quote_hash"],
						**options,
					)
					receipt.reset_mock()
					result = retail_invoice.save(cart, **args)
					invoice = result["pos_invoice"]
					self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 1)
					if requested is None:
						receipt.assert_not_called()
					else:
						receipt.assert_called_once()
						self.assertEqual(receipt.call_args.kwargs["requested"], requested)
						self.assertEqual(result["print_job"]["status"], "Queued")
					receipt.reset_mock()
					self.assertEqual(retail_invoice.save(cart, **args)["pos_invoice"], invoice)
					self.assertEqual(receipt.call_count, int(requested is True))

	def test_customer_price_rule_foreign_payment_and_reversals(self):
		customer = frappe.copy_doc(frappe.get_doc("Customer", self.profile.customer))
		customer.customer_name = "FX Retail " + uuid4().hex[:10]
		customer.default_currency = "USD"
		customer.set("accounts", [])
		base = frappe.get_cached_doc(
			"Account", frappe.get_cached_value("Company", self.profile.company, "default_receivable_account")
		)
		account = frappe.get_doc(
			dict(
				doctype="Account",
				account_name="FX " + uuid4().hex[:8],
				parent_account=base.parent_account,
				company=self.profile.company,
				account_type="Receivable",
				account_currency="USD",
			)
		).insert()
		customer.append("accounts", dict(company=self.profile.company, account=account.name))
		prices = frappe.get_doc(
			dict(
				doctype="Price List",
				price_list_name="FX " + uuid4().hex[:8],
				currency="USD",
				selling=1,
				enabled=1,
			)
		).insert()
		customer.default_price_list = prices.name
		customer.insert()
		exchange = dict(
			doctype="Currency Exchange",
			date=nowdate(),
			from_currency="USD",
			to_currency="EGP",
			exchange_rate=50,
			for_selling=1,
		)
		existing = frappe.db.get_value(
			"Currency Exchange",
			{k: exchange[k] for k in ("date", "from_currency", "to_currency", "for_selling")},
			"name",
		)
		if existing:
			frappe.db.set_value("Currency Exchange", existing, "exchange_rate", 50)
		else:
			frappe.get_doc(exchange).insert()
		frappe.get_doc(
			dict(
				doctype="Item Price",
				price_list=prices.name,
				price_list_rate=2,
				item_code=self.product.item,
				uom=self.product.uom,
				valid_from=nowdate(),
			)
		).insert()
		frappe.db.set_value("POS Profile", self.profile.name, "ignore_pricing_rule", 0)
		rule = frappe.get_doc(
			dict(
				doctype="Pricing Rule",
				title="Retail quantity " + uuid4().hex[:6],
				apply_on="Item Code",
				items=[dict(item_code=self.product.item, uom=self.product.uom)],
				price_or_product_discount="Price",
				selling=1,
				company=self.profile.company,
				applicable_for="Customer",
				customer=customer.name,
				min_qty=4,
				rate_or_discount="Discount Percentage",
				discount_percentage=10,
				valid_from=nowdate(),
				condition="currency == 'USD'",
				currency="USD",
			)
		).insert()
		cart = self.cart
		cart["customer"] = customer.name
		cart["lines"][0]["qty"] = 3
		self.assertEqual(retail_invoice.quote(cart)["lines"][0]["rate"], 2)
		cart["lines"][0]["qty"] = 5
		held = retail_invoice.save(cart)
		cart = retail_invoice.load(held["name"])
		quote = retail_invoice.quote(cart)
		self.assertEqual(quote["lines"][0]["rules"], [rule.name])
		self.assertAlmostEqual(quote["lines"][0]["rate"], 1.8)
		self.assertEqual(
			(quote["currency"], quote["base_currency"], quote["conversion_rate"]), ("USD", "EGP", 50)
		)
		total = float(round_pos_payable(quote["total"]))
		payments = [dict(mode_of_payment=self.cash, amount=total)]
		with self.assertRaisesRegex(frappe.ValidationError, "exchange rate changed"):
			retail_invoice.save(
				cart, payments, expected_total=total, expected_currency="USD", expected_rate=49
			)
		with self.assertRaisesRegex(frappe.ValidationError, "cart pricing changed"):
			retail_invoice.save(
				cart,
				payments,
				expected_total=total,
				expected_currency="USD",
				expected_rate=50,
				expected_quote="stale",
			)
		result = retail_invoice.save(
			cart,
			payments,
			expected_total=total,
			expected_currency="USD",
			expected_rate=50,
			expected_quote=quote["quote_hash"],
		)
		invoice = frappe.get_doc("POS Invoice", result["pos_invoice"])
		sale = frappe.get_doc("Sales Invoice", invoice.consolidated_invoice)
		self.assertEqual(
			(sale.currency, sale.payments[0].base_amount, sale.outstanding_amount), ("USD", 50 * total, 0)
		)
		receipt = retail_receipt.get_receipt(invoice.name, invoice.name)
		self.assertEqual((receipt["total"], receipt["base_total"]), (total, total * 50))
		tender = next(r for r in retail_invoice.tenders(self.session.name) if r.invoice == invoice.name)
		self.assertEqual(tender.amount, total * 50)
		history = next(row for row in retail_activity.invoices(self.store) if row["name"] == invoice.name)
		self.assertEqual(history["total"] * history["conversion_rate"], total * 50)
		reason = frappe.get_doc(
			dict(
				doctype="POS Action Reason",
				reason="Return " + uuid4().hex[:8],
				applies_to="Return",
				enabled=1,
			)
		).insert()
		items = [dict(source_pos_invoice_item=invoice.items[0].name, qty=5)]
		plan = pos.preview_pos_return(invoice.name, items, reason.name)
		self.assertEqual((plan["refund_total"], plan["currency"]), (total, "USD"))
		result = pos.request_pos_return(
			invoice.name, items, plan["payments"], reason.name, request_id=str(uuid4())
		)
		self.assertEqual(retail_invoice.shift_refund_payments([result["name"]])[0].amount, total * 50)
		linked = frappe.get_doc("POS Invoice", result["return_pos_invoice"])
		self.assertEqual(linked.base_rounded_total, -total * 50)
		self.assertTrue(linked.consolidated_invoice)
		cart.pop("name")
		cart.update(client_id=str(uuid4()), receiptlessReturn=True)
		refund = retail_return.preview(cart)
		self.assertEqual(refund["currency"], "USD")
		name = retail_return.submit(cart, "Refund", refund["amount"], self.cash, "USD", 50)
		movements = retail_activity.till_activity(self.store)["movements"]
		self.assertEqual(next(row["amount"] for row in movements if row["reference"] == name), -total * 50)


		# Native v15 redemption GL uses base currency. The invoice currency columns must
		# still reconcile when a customer's points fund part of a foreign-currency sale.
		company = frappe.get_cached_doc("Company", self.profile.company)
		program = frappe.get_doc(dict(
			doctype="Loyalty Program", loyalty_program_name="FX loyalty " + uuid4().hex[:8],
			company=company.name, from_date=nowdate(), expense_account=company.default_expense_account,
			cost_center=company.cost_center, conversion_factor=5,
			collection_rules=[dict(tier_name="Member", collection_factor=8)],
		)).insert()
		customer.db_set("loyalty_program", program.name)
		cart.pop("receiptlessReturn")
		for points in (0, 10):
			cart.update(client_id=str(uuid4()), loyalty_program=program.name, loyalty_points=points,
				loyalty_value=points/10)
			tenders = [dict(mode_of_payment=self.cash, amount=total-points/10)]
			paid = retail_invoice.save(cart, tenders, expected_total=total, expected_currency="USD", expected_rate=50)
		posted = frappe.db.get_value("POS Invoice", paid["pos_invoice"], "consolidated_invoice")
		self.assertEqual(frappe.db.get_value("Sales Invoice", posted, "outstanding_amount"), 0)
		self.assertEqual(frappe.db.get_value("GL Entry", {"voucher_no":posted, "party":customer.name,
			"credit":50, "is_cancelled":0}, "credit_in_transaction_currency"), 1)

	def test_inclusive_tax_and_net_discount_use_erp_net_amount(self):
		template_name = next(row["tax_template"] for row in pos.get_order_types(self.store)
			if row["name"] == self.cart["order_type"])
		template = frappe.get_doc("Sales Taxes and Charges Template", template_name)
		for row in template.taxes:
			row.db_set("included_in_print_rate", 1)
		frappe.clear_document_cache(template.doctype, template.name)
		self.addCleanup(frappe.clear_document_cache, template.doctype, template.name)
		self.cart["lines"][0]["qty"] = 10
		quote = retail_invoice.quote(self.cart)
		self.assertAlmostEqual(quote["subtotal"] + quote["tax"], quote["total"], places=2)
		self.assertEqual(quote["total"], 120)
		frappe.db.set_value("Store", self.store, "manual_discount_scope", "Net Total")
		operator = frappe.db.get_value("POS User", {"user":"Administrator","enabled":1})
		frappe.db.set_value("POS User",operator,{"can_apply_manual_discount":1, "max_manual_discount_percent":10})
		self.cart["pendingDiscount"] = dict(type="Amount",value=11,reason="Test discount")
		self.assertTrue(retail_invoice.review_discount(self.cart)["requires_manager_authorization"])
		with self.assertRaisesRegex(frappe.ValidationError, "authorizer approval"):
			retail_invoice.quote(self.cart)
		self.cart["pendingDiscount"].update(type="Percentage",value=10)
		discounted = retail_invoice.quote(self.cart)
		self.assertAlmostEqual(discounted["discount"], quote["subtotal"] * .1, places=2)
		self.assertAlmostEqual(discounted["subtotal"] - discounted["discount"] + discounted["tax"], discounted["total"], places=2)
		held = retail_invoice.save(self.cart)
		self.assertEqual(held["subtotal"], retail_invoice.load(held["name"])["subtotal"])

	def test_rate_and_name_permission_and_stale_revision(self):
		operator = frappe.db.get_value("POS User", {"user": "Administrator", "enabled": 1}, "name")
		frappe.db.set_value("POS User", operator, "can_maintain_retail_prices", 0)
		self.cart["lines"][0]["invoice_title"] = "QA receipt name"
		with self.assertRaises(frappe.PermissionError):
			retail_invoice.quote(self.cart)
		with self.assertRaises(frappe.PermissionError):
			retail_pricing.maintenance(self.cart, "water")
		frappe.db.set_value("POS User", operator, "can_maintain_retail_prices", 1)
		original = retail_pricing.maintenance(self.cart, "water")
		rate = original["rate"] + 1
		retail_pricing.update_rate(self.cart, "water", original["price_list"], original["modified"], rate)
		with self.assertRaisesRegex(frappe.ValidationError, "list price changed"):
			retail_pricing.update_rate(
				self.cart, "water", original["price_list"], original["modified"], rate + 1
			)
		self.assertEqual(retail_invoice.quote(self.cart)["lines"][0]["rate"], rate)
		held = retail_invoice.save(self.cart)
		invoice = frappe.get_doc("POS Invoice", held["name"])
		self.assertEqual(invoice.items[0].item_name, "QA receipt name")
		self.assertNotEqual(frappe.db.get_value("Item", self.product.item, "item_name"), "QA receipt name")
