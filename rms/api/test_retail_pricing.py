"""ERP pricing and currency regressions for the seeded Retail Demo Store."""

from unittest import TestCase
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
		with self.assertRaisesRegex(frappe.ValidationError, "limited to"):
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
