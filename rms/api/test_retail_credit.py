"""Customer-account posting regression tests. The integration case uses the seeded retail demo till."""

import unittest
from decimal import Decimal
from uuid import uuid4

import frappe
from frappe.utils import add_days, nowdate

from rms.api import pos, retail_credit, retail_invoice, retail_register


class TestRefundAllocation(unittest.TestCase):
	def test_split_refund_is_limited_to_each_original_tender(self):
		result = retail_credit.plan_refund({"Cash": Decimal("20"), "Card": Decimal("80")}, "90", "Card")
		self.assertEqual(
			result, [{"mode_of_payment": "Card", "amount": 80}, {"mode_of_payment": "Cash", "amount": 10}]
		)
		with self.assertRaises(frappe.ValidationError):
			retail_credit.plan_refund({"Cash": Decimal("20")}, "20.01")

	def test_invalid_amounts(self):
		for value in ("NaN", "Infinity", ".001", "", None):
			with self.subTest(value=value), self.assertRaises(frappe.ValidationError):
				retail_credit.money(value)


class TestRetailCreditCycle(unittest.TestCase):
	def setUp(self):
		if not frappe.conf.get("allow_tests"):
			self.skipTest("Requires an isolated test site")
		user = frappe.session.user
		frappe.set_user("Administrator")
		self.addCleanup(frappe.set_user, user)
		self.addCleanup(frappe.db.rollback)
		self.shift = pos.get_user_session("Retail Demo Store")
		if (
			not self.shift
			or self.shift.status != "Open"
			or not frappe.db.exists("Selling Product", "Demo Bottled Water")
		):
			self.skipTest("Requires an open Retail Demo Store test fixture")
		self.store = self.shift.store
		profile = frappe.get_doc("POS Profile", self.shift.pos_profile)
		profile.db_set("allow_partial_payment", 1)
		for row in profile.payments:
			row.db_set("allow_in_returns", 1)
		self.cash = next(
			r.mode_of_payment
			for r in profile.payments
			if frappe.get_cached_value("Mode of Payment", r.mode_of_payment, "type") == "Cash"
		)
		self.customer = frappe.copy_doc(frappe.get_doc("Customer", profile.customer))
		self.customer.customer_name = "Retail credit test " + uuid4().hex[:8]
		self.customer.insert()
		self.due = str(add_days(nowdate(), 5))
		self.reason = (
			frappe.get_doc(
				{
					"doctype": "POS Action Reason",
					"reason": "Return " + uuid4().hex[:8],
					"applies_to": "Return",
					"enabled": 1,
				}
			)
			.insert()
			.name
		)

	def sale(self, qty, paid):
		order = pos.save_order(
			{
				"store": self.store,
				"restaurant_brand": "Retail Demo",
				"order_type": "Demo Counter Sale",
				"customer": self.customer.name,
				"items": [{"selling_product": "Demo Bottled Water", "qty": qty}],
			}
		)
		doc = frappe.get_doc("POS Order", order["name"])
		if not all(row.sent_to_kitchen for row in doc.items):
			pos.confirm_order(doc.name)
			doc.reload()
		args = {
			"order_name": doc.name,
			"expected_modified": str(doc.modified),
			"credit_due_date": self.due,
			"payments": [{"mode_of_payment": self.cash, "amount": paid}] if paid else [],
		}
		ref = retail_register.settle(**args)["pos_invoice"]
		self.assertEqual(retail_register.settle(**args)["pos_invoice"], ref)
		invoice = frappe.get_doc("POS Invoice", ref)
		self.assertEqual(
			str(frappe.db.get_value("Sales Invoice", invoice.consolidated_invoice, "due_date")), self.due
		)
		return invoice

	def settle(self, allocations, amount, source="Receipt", document=""):
		args = {
			"store": self.store,
			"customer": self.customer.name,
			"allocations": allocations,
			"source_type": source,
			"source_name": document,
			"amount": amount,
			"mode_of_payment": self.cash if source == "Receipt" else "",
			"request_id": str(uuid4()),
		}
		result = retail_credit.settle(**args)
		self.assertEqual(retail_credit.settle(**args), result)
		return result["document"]

	def balance(self, name):
		return frappe.db.get_value("Sales Invoice", name, "outstanding_amount")

	def test_direct_invoice_hold_partial_charge_and_customer_credit_return(self):
		from rms.pos_rounding import round_pos_payable

		counts = {dt: frappe.db.count(dt) for dt in ("POS Order", "Kitchen Ticket")}
		cart = dict(
			client_id=str(uuid4()),
			store=self.store,
			brand="Retail Demo",
			order_type="Demo Counter Sale",
			lines=[dict(key="water", product="Demo Bottled Water", qty=2)],
		)
		held = retail_invoice.save(cart)
		self.assertEqual(retail_invoice.save(cart)["name"], held["name"])
		cart = retail_invoice.load(held["name"])
		cart["customer"] = self.customer.name
		total = float(round_pos_payable(retail_invoice.quote(cart)["total"]))
		rows = [dict(mode_of_payment=self.cash, amount=1)]
		result = retail_invoice.save(cart, rows, expected_total=total, on_account=True)
		self.assertEqual(result, retail_invoice.save(cart, rows, expected_total=total, on_account=True))
		with self.assertRaises(frappe.ValidationError):
			retail_invoice.save(cart, [], self.due, total)
		invoice = frappe.get_doc("POS Invoice", result["pos_invoice"])
		self.assertEqual(invoice.name, held["name"])
		self.assertEqual(invoice.customer, self.customer.name)
		self.assertEqual(self.balance(invoice.consolidated_invoice), total - 1)
		self.settle({invoice.consolidated_invoice: 1}, 1)
		result = pos.request_pos_return(
			source_pos_invoice=invoice.name,
			items=[dict(source_pos_invoice_item=invoice.items[0].name, qty=2)],
			action_reason=self.reason,
			return_outcome="Customer Credit",
			payments=[],
			request_id=str(uuid4()),
		)
		note = frappe.db.get_value("POS Invoice", result["return_pos_invoice"], "consolidated_invoice")
		self.assertEqual(self.balance(note), -2)
		self.assertEqual(self.balance(invoice.consolidated_invoice), 0)
		self.assertEqual(counts, {dt: frappe.db.count(dt) for dt in counts})

	def test_unpaid_invoice_assigns_due_date_from_customer_terms(self):
		from erpnext.accounts.party import get_due_date
		from rms.pos_rounding import round_pos_payable

		cart = dict(
			client_id=str(uuid4()), store=self.store, customer=self.customer.name,
			brand="Retail Demo", order_type="Demo Counter Sale",
			lines=[dict(key="water", product="Demo Bottled Water", qty=1)],
		)
		total = float(round_pos_payable(retail_invoice.quote(cart)["total"]))
		result = retail_invoice.save(cart, [], expected_total=total, on_account=True)
		invoice = frappe.get_doc("POS Invoice", result["pos_invoice"])
		due = get_due_date(invoice.posting_date, "Customer", invoice.customer, invoice.company)
		self.assertEqual(str(invoice.due_date), str(due))
		self.assertEqual(self.balance(invoice.consolidated_invoice), total)

	def test_return_without_invoice_posts_once_and_only_refunds_affect_till(self):
		from rms.api import retail_activity, retail_return

		cart = dict(
			store=self.store,
			customer=self.customer.name,
			brand="Retail Demo",
			order_type="Demo Counter Sale",
			lines=[dict(product="Demo Bottled Water", qty=2)],
		)
		cart["client_id"] = str(uuid4())
		amount = retail_return.preview(cart)["amount"]
		outcome = "Refund"
		method = self.cash
		self.shift.update_expected_amounts()

		def expected_cash():
			return next(r.expected_amount for r in self.shift.payments if r.mode_of_payment == self.cash)

		before = expected_cash()
		with self.assertRaises(frappe.ValidationError):
			retail_return.submit(cart, "Customer Credit", amount)
		with self.assertRaises(frappe.ValidationError):
			retail_return.submit(cart, outcome, amount + 1, method)
		name = retail_return.submit(cart, outcome, amount, method)
		self.assertEqual(retail_return.submit(cart, outcome, amount, method), name)
		doc = frappe.get_doc("POS Invoice", name)
		self.assertTrue(doc.is_return)
		self.assertFalse(doc.return_against)
		self.assertEqual(doc.items[0].qty, -2)
		self.assertEqual(self.balance(doc.consolidated_invoice), 0)
		self.shift.update_expected_amounts()
		self.assertEqual(expected_cash(), before - amount)
		row = next(r for r in retail_activity.invoices(self.store) if r["name"] == name)
		self.assertEqual(row["status"], "returned")
		self.assertEqual(row["customer_credit"], 0)

	def test_shift_reconciles_direct_sales_collections_and_refunds(self):
		from unittest.mock import patch
		from rms.api import retail_return
		from rms.pos_rounding import round_pos_payable

		# Isolate a new register period inside the fixture transaction. ERPNext's
		# consolidation normally commits internally, so suppress commits until rollback.
		with patch.object(frappe.db, "commit"):
			self.shift.db_set("status", "Closed")
			frappe.db.set_value("POS Opening Entry", self.shift.pos_opening_entry, "status", "Closed")
			opened = pos.open_session(self.store, {self.cash: 100})
			card = next(r.mode_of_payment for r in self.shift.payments if r.mode_of_payment != self.cash)
			cart = dict(
				store=self.store,
				brand="Retail Demo",
				order_type="Demo Counter Sale",
				customer=self.customer.name,
				lines=[dict(product="Demo Bottled Water", qty=2)],
			)
			total = float(round_pos_payable(retail_invoice.quote(cart)["total"]))
			invoices = []
			for method, received, due in [
				(self.cash, total, None),
				(card, total, None),
				(self.cash, 1, self.due),
			]:
				cart["client_id"] = str(uuid4())
				invoices.append(
					retail_invoice.save(cart, [dict(mode_of_payment=method, amount=received)], due, total)[
						"pos_invoice"
					]
				)
			sale = frappe.db.get_value("POS Invoice", invoices[-1], "consolidated_invoice")
			self.settle({sale: 2}, 2)
			cart["client_id"] = str(uuid4())
			refund = retail_return.submit(cart, "Refund", total, self.cash)
			frappe.db.set_value("POS User", {"user": frappe.session.user}, "can_view_expected_amounts", 1)
			amounts = {r["method"]: r["expected"] for r in retail_register.balances(self.store)}
			self.assertEqual(amounts[self.cash], 103)
			self.assertEqual(amounts[card], total)
			amounts[self.cash] -= 1
			result = pos.close_session(opened["name"], amounts)
			self.assertEqual(result["status"], "Closed")
			closing = frappe.get_doc("POS Closing Entry", result["pos_closing_entry"])
			cash = next(r for r in closing.payment_reconciliation if r.mode_of_payment == self.cash)
			self.assertEqual(
				(cash.opening_amount, cash.expected_amount, cash.closing_amount, cash.difference),
				(100, 103, 102, -1),
			)
			self.assertEqual({r.pos_invoice for r in closing.pos_transactions}, set(invoices[:2]))
			self.assertAlmostEqual(
				closing.grand_total,
				sum(frappe.db.get_value("POS Invoice", n, "grand_total") for n in invoices + [refund]),
			)
			self.assertEqual(self.balance(sale), total - 3)
			self.assertEqual(pos.close_session(opened["name"], amounts)["pos_closing_entry"], closing.name)
			with self.assertRaises(frappe.ValidationError):
				pos.close_session(opened["name"], dict(amounts, **{self.cash: 103}))

	def test_write_off_and_return_policy(self):
		from rms.api import retail_writeoff
		from rms.rms.doctype.pos_return.pos_return import return_window_closed

		profile = frappe.get_doc("POS Profile", self.shift.pos_profile)
		company = frappe.get_doc("Company", profile.company)
		profile.db_set("write_off_limit", 5)
		profile.db_set("write_off_account", company.write_off_account or company.default_expense_account)
		profile.db_set("write_off_cost_center", company.cost_center)
		sale = self.sale(2, 1)
		target = sale.consolidated_invoice
		self.settle({target: self.balance(target) - 2}, self.balance(target) - 2)
		args = dict(
			store=self.store,
			customer=self.customer.name,
			invoice=target,
			amount=2,
			reason="Cash rounding",
			request_id=str(uuid4()),
		)
		user = pos.get_active_pos_user(frappe.session.user)
		frappe.db.set_value("POS User", user, "can_write_off_residual", 0)
		with self.assertRaises(frappe.PermissionError):
			retail_writeoff.post(**args)
		frappe.db.set_value("POS User", user, "can_write_off_residual", 1)
		with self.assertRaises(frappe.ValidationError):
			retail_writeoff.post(**dict(args, amount=6))
		cash = retail_register.balances(self.store)
		result = retail_writeoff.post(**args)
		self.assertEqual(retail_writeoff.post(**args), result)
		self.assertEqual(self.balance(target), 0)
		self.assertEqual(frappe.db.get_value("Journal Entry", result["document"], "docstatus"), 1)
		self.assertEqual(cash, retail_register.balances(self.store))
		with self.assertRaises(frappe.ValidationError):
			retail_credit.return_split(sale, profile, sale.rounded_total, "Customer Credit")

		frappe.db.set_value("Store", self.store, "retail_return_days", 7)
		self.assertFalse(return_window_closed(self.store, add_days(nowdate(), -7)))
		self.assertTrue(return_window_closed(self.store, add_days(nowdate(), -8)))
		frappe.db.set_value("POS Invoice", sale.name, "posting_date", add_days(nowdate(), -8))
		with self.assertRaisesRegex(frappe.ValidationError, "return window"):
			pos.preview_pos_return(
				sale.name,
				[dict(source_pos_invoice_item=sale.items[0].name, qty=1)],
				action_reason=self.reason,
			)

	def test_sale_receipt_and_final_settlement(self):
		# The retail demo order type charges 14% VAT and rounds to the nearest EGP.
		product = frappe.get_doc("Selling Product", "Demo Bottled Water")
		product.selling_price = 877.19
		for row in product.selling_prices:
			row.selling_price = product.selling_price
		product.save()
		invoice = self.sale(1, 300)
		self.assertEqual(invoice.rounded_total, 1000)
		sale = invoice.consolidated_invoice
		self.assertEqual(self.balance(sale), 700)
		self.settle({sale: 200}, 200)
		self.assertEqual(self.balance(sale), 500)
		with self.assertRaises(frappe.ValidationError):
			self.settle({sale: 501}, 501)
		self.settle({sale: 500}, 500)
		self.assertEqual(self.balance(sale), 0)

	def test_return_pays_debt_then_leaves_reusable_credit(self):
		first, second = self.sale(3, 8), self.sale(3, 0)
		a, b = first.consolidated_invoice, second.consolidated_invoice
		receipt = self.settle({a: 2, b: 3}, 10)
		self.assertEqual(frappe.db.get_value("Payment Entry", receipt, "unallocated_amount"), 5)
		self.settle({a: 4}, 4, "Payment Entry", receipt)
		self.assertEqual(frappe.db.get_value("Payment Entry", receipt, "unallocated_amount"), 1)
		args = {
			"source_pos_invoice": first.name,
			"return_outcome": "Customer Credit",
			"items": [{"source_pos_invoice_item": first.items[0].name, "qty": 3}],
			"action_reason": self.reason,
		}
		preview = pos.preview_pos_return(**args)
		self.assertEqual(preview["receivable_reduction"], self.balance(a))
		self.assertEqual(preview["customer_credit"], 14)
		self.assertEqual(preview["payments"], [])
		args.update(payments=[], request_id=str(uuid4()))
		with self.assertRaises(frappe.ValidationError):
			pos.request_pos_return(**args, expected_reduction=preview["receivable_reduction"] + 1)
		self.assertFalse(frappe.db.exists("POS Return", {"source_pos_invoice": first.name}))
		result = pos.request_pos_return(**args)
		self.assertEqual(pos.request_pos_return(**args)["name"], result["name"])
		note = frappe.db.get_value("POS Invoice", result["return_pos_invoice"], "consolidated_invoice")
		self.assertEqual(self.balance(a), 0)
		self.assertEqual(self.balance(note), -14)
		self.settle({b: 7}, 7, "Sales Invoice", note)
		self.assertEqual(self.balance(note), -7)
		self.assertEqual(self.balance(b), second.rounded_total - 10)
		self.assertFalse(pos.get_returnable_sale_items(first.name))
		# Seven of the ten settled on invoice B came from a credit note. Only three came from tender.
		with self.assertRaises(frappe.ValidationError):
			pos.preview_pos_return(
				second.name,
				[{"source_pos_invoice_item": second.items[0].name, "qty": 3}],
				action_reason=self.reason,
				return_outcome="Refund",
			)

	def test_successive_returns_preserve_original_rounded_total(self):
		invoice = self.sale(3, 8)
		slices = []
		for units_remaining in (3, 2, 1):
			self.assertEqual(pos.get_returnable_sale_items(invoice.name)[0].qty, units_remaining)
			args = {
				"source_pos_invoice": invoice.name,
				"return_outcome": "Customer Credit",
				"items": [{"source_pos_invoice_item": invoice.items[0].name, "qty": 1}],
				"action_reason": self.reason,
			}
			plan = pos.preview_pos_return(**args)
			slices.append(plan["refund_total"])
			pos.request_pos_return(
				**args, payments=[], request_id=str(uuid4()), expected_reduction=plan["receivable_reduction"]
			)
		self.assertEqual(sum(slices), invoice.rounded_total)
		self.assertEqual(self.balance(invoice.consolidated_invoice), 0)
		self.assertFalse(pos.get_returnable_sale_items(invoice.name))
