"""Real drawer shifts through ERPNext posting; run only on a site with allow_tests enabled."""

import unittest
from unittest.mock import patch

import frappe
from frappe.utils import flt

from rms import registers, treasury
from rms.api import pos, retail_invoice, retail_register, retail_till
from rms.api.drawer_balances import get_balances
from rms.expenses import create_shift_expense


def ensure(doctype, name, values):
	"""Reuse a record the test site already has."""
	if frappe.db.exists(doctype, name):
		return frappe.get_doc(doctype, name)
	if doctype in ("Selling Product", "Product Category"):
		# A global ERPNext Warehouse default must not override Store fallbacks.
		values = {"default_warehouse": "", **values}
	return frappe.get_doc({"doctype": doctype, **values}).insert(ignore_permissions=True)


class TestTreasuryCycle(unittest.TestCase):
	def setUp(self):
		if not frappe.conf.get("allow_tests") or frappe.conf.get("arab_streaming_site_role") == "Slave":
			self.skipTest("Requires a test site that can provision a local Store")
		self.user = frappe.session.user
		frappe.set_user("Administrator")
		commit = patch.object(frappe.db, "commit")
		commit.start()
		self.addCleanup(self.cleanup_site)
		self.addCleanup(commit.stop)
		self.provision()

	def cleanup_site(self):
		frappe.local.request = None
		frappe.set_user("Administrator")
		frappe.db.rollback()
		frappe.clear_cache()
		frappe.set_user(self.user)

	def provision(self):
		company = frappe.get_doc(dict(doctype="Company", company_name="RMS Drawer Test", abbr="RDT", country="Egypt",
			default_currency="EGP", create_chart_of_accounts_based_on="Standard Template", chart_of_accounts="Standard",
		)).insert(ignore_permissions=True)
		self.company = C = company.name
		self.office_cash = frappe.db.get_value("Account", {"company": C, "account_type": "Cash", "is_group": 0}, "name")
		frappe.db.set_value("Company", C, "default_cash_account", self.office_cash)
		bank_group = frappe.db.get_value("Account", {"company": C, "account_type": "Bank", "is_group": 1}, "name")
		self.card_account, self.store_card = (treasury._create_account(C, title, bank_group, account_type="Bank")
			for title in ("Card Clearing", "Store Card Clearing"))
		self.cash, self.card, self.wallet = (
			ensure("Mode of Payment", name, dict(mode_of_payment=name, type=kind,
				accounts=[dict(company=C, default_account=account)])).name
			for name, kind, account in (("Drawer Cash", "Cash", self.office_cash), ("Drawer Card", "Bank", self.card_account),
				("Drawer Wallet", "Bank", self.card_account)))
		warehouse = frappe.db.get_value("Warehouse", {"company": C, "is_group": 0}, "name")
		tax_group = frappe.db.get_value("Account", {"company": C, "account_type": "Tax", "is_group": 1}, "name")
		vat = treasury._create_account(C, "Drawer VAT", tax_group, account_type="Tax")
		taxes = frappe.get_doc(dict(doctype="Sales Taxes and Charges Template", title="Drawer VAT", company=C,
			taxes=[dict(charge_type="On Net Total", account_head=vat, rate=0, description="VAT")])).insert(ignore_permissions=True).name
		customer = ensure("Customer", "Drawer Walk-in", dict(customer_name="Drawer Walk-in", customer_type="Individual",
			customer_group="Individual", territory="All Territories")).name
		prices = ensure("Price List", "Drawer Prices", dict(price_list_name="Drawer Prices", currency="EGP", selling=1, enabled=1)).name
		profile = ensure("POS Profile", "Drawer Register", dict(name="Drawer Register", company=C, warehouse=warehouse,
			currency="EGP", customer=customer, selling_price_list=prices, income_account=company.default_income_account,
			expense_account=company.default_expense_account, cost_center=company.cost_center,
			write_off_account=company.round_off_account, write_off_cost_center=company.cost_center, write_off_limit=1,
			account_for_change_amount=self.office_cash, update_stock=0, ignore_pricing_rule=1,
			payments=[dict(mode_of_payment=m, default=int(m == self.cash), allow_in_returns=1) for m in (self.cash, self.card, self.wallet)])).name
		self.kind = ensure("Order Type", "Drawer Takeaway", dict(title="Drawer Takeaway", enabled=1,
			accounts=[dict(company=C, income_account=company.default_income_account,
				cost_of_goods_sold_account=company.default_expense_account)])).name
		brand = ensure("Restaurant Brand", "Drawer Brand", dict(title="Drawer Brand", enabled=1))
		self.brand = brand.name
		self.store = ensure("Store", "Drawer Store", dict(title="Drawer Store", store_code="D/01", abbreviation="DRW", company=C, pos_profile=profile,
			default_warehouse=warehouse, enabled=1, brands=[dict(restaurant_brand=brand.name, is_default=1)],
			order_type_taxes=[dict(order_type=self.kind, sales_taxes_and_charges_template=taxes)]))
		category = ensure("Product Category", "Drawer Category", dict(title="Drawer Category", enabled=1, is_group=0, item_group="Products")).name
		menu = ensure("Store Menu", "Drawer Menu", dict(title="Drawer Menu", restaurant_brand=brand.name, enabled=1,
			categories=[dict(product_category=category)])).name
		brand.append("menus", dict(store_menu=menu))
		brand.save(ignore_permissions=True)
		self.product = ensure("Selling Product", "Drawer Tea", dict(title="Drawer Tea", product_category=category, uom="Nos",
			enabled=1, selling_price=100, maintain_stock=0)).name
		self.category = ensure("Expense Category", "Drawer Supplies", dict(title="Drawer Supplies", company=C, enabled=1,
			expense_account=company.default_expense_account, cost_center=company.cost_center)).name
		self.cashiers = [self.cashier(n) for n in ("one", "two")]
		self.safe = self.new_treasury("Drawer Safe", treasury_type="Main Safe")
		self.drawers = [self.new_treasury(f"Drawer {n}", treasury_type="Cashier Drawer", main_safe=self.safe.name,
			accounts=[dict(mode_of_payment=self.card, account=self.store_card)]) for n in (1, 2)]
		for n, drawer in enumerate(self.drawers, 1):
			self.store.append("pos_devices", dict(device_name=f"Counter {n}", treasury=drawer.name))
		self.store.save(ignore_permissions=True)
		self.links = [row.register_id for row in self.store.pos_devices]

	def new_treasury(self, title, **values):
		return frappe.get_doc(dict(doctype="Treasury", title=title, store=self.store.name, enabled=1, **values)).insert()

	def cashier(self, name):
		email = f"drawer-{name}@example.invalid"
		ensure("User", email, dict(email=email, first_name=f"Drawer {name}", send_welcome_email=0, enabled=1,
			roles=[dict(role="POS Cashier"), dict(role="POS Manager"), dict(role="Accounts User")]))
		ensure("POS User", email, dict(user=email, enabled=1, can_checkout=1, can_payout=1, can_view_open_orders=1,
			stores=[dict(store=self.store.name, default_store=1)]))
		return email

	def at(self, counter, cashier=0):
		frappe.local.request = frappe._dict(headers={registers.HEADER: self.links[counter]} if counter is not None else {},
			method="POST", path="/api/method/test")
		frappe.set_user(self.cashiers[cashier])

	def sell(self, qty, payments):
		cart = dict(store=self.store.name, brand=self.brand, order_type=self.kind, customer="Drawer Walk-in",
			client_id=frappe.generate_hash(length=32), lines=[dict(product=self.product, qty=qty, id="1")])
		result = retail_invoice.save(cart=cart, payments=frappe.as_json([dict(mode_of_payment=m, amount=a) for m, a in payments]),
			expected_total=qty * 100, print_receipt=0)
		return frappe.get_doc("POS Invoice", result["pos_invoice"])

	def live(self):
		return next(row for row in get_balances()["stores"] if row["name"] == self.store.name)

	def balance(self, account):
		return flt(frappe.db.sql("select sum(debit-credit) from `tabGL Entry` where account=%s and is_cancelled=0", account)[0][0], 2)

	def close(self, session, cash, card=0, wallet=0, **kwargs):
		result = pos.close_session(session, frappe.as_json({self.cash: cash, self.card: card, self.wallet: wallet}), **kwargs)
		self.assertEqual(result["status"], "Closed", result)
		return frappe.get_doc("Cashier Session", session)

	def test_drawer_money_from_opening_float_to_the_next_shift(self):
		drawer, other = (d.cash_account for d in self.drawers)
		self.assertEqual(self.links, ["d-01-1", "d-01-2"])
		self.at(None)
		with self.assertRaisesRegex(frappe.ValidationError, "cashier link"):
			pos.open_session(self.store.name)
		self.at(0)
		session = pos.open_session(self.store.name, frappe.as_json({self.cash: 500}))["name"]
		self.assertEqual((self.balance(drawer), self.balance(self.safe.cash_account)), (500, -500))

		sale = self.sell(3, [(self.cash, 500)])  # 200 change
		live = self.live()
		self.assertEqual([(d["status"], d["cash"]) for d in live["drawers"]], [("Open", 800), ("Unused", 0)])
		self.assertEqual((live["drawers"][0]["opening"], live["drawers"][0]["movement"], live["cash"]), (500, 300, 800))
		self.assertEqual(self.balance(drawer), 500)  # The sale is not in the ledger until the shift closes.
		self.assertEqual((sale.payments[0].account, sale.account_for_change_amount), (drawer, drawer))
		self.sell(2, [(self.cash, 100), (self.card, 100)])
		self.sell(1, [(self.wallet, 100)])
		expense = create_shift_expense(self.category, 50, self.cash)
		self.assertEqual(frappe.db.get_value("Shift Expense", expense["name"], "payment_account"), drawer)

		self.at(1)
		for blocked in (lambda: self.sell(1, [(self.cash, 100)]), lambda: create_shift_expense(self.category, 5, self.cash),
			lambda: self.close(session, 0), lambda: pos.open_session(self.store.name)):
			with self.assertRaisesRegex(frappe.ValidationError, "Counter 1"):
				blocked()
		self.at(0, cashier=1)
		with self.assertRaisesRegex(frappe.ValidationError, "already has an open shift"):
			pos.open_session(self.store.name)

		self.at(0)
		doc = frappe.get_doc("Cashier Session", session)
		self.assertEqual(retail_till.deposit_options(doc), {self.cash: [self.safe.cash_account]})
		retail_till.move(session, "Till Deposit", self.safe.cash_account, 100, self.cash, frappe.generate_hash(length=32))
		# 500 + 300 + 100 - 50 - 100 = 750 expected; 740 counted.
		with self.assertRaisesRegex(frappe.ValidationError, "cannot exceed the counted cash"):
			self.close(session, 740, 100, 100, deposit_amount=741)
		shown = self.live()["drawers"][0]
		self.assertEqual((shown["cash"], shown["other"]), (750, [dict(method=self.card, amount=100), dict(method=self.wallet, amount=100)]))
		doc = self.close(session, 740, 100, 100, deposit_amount=240)
		live = self.live()
		self.assertEqual((live["drawers"][0]["status"], live["drawers"][0]["cash"]), ("Closed", 500))
		self.assertEqual(live["safes"][0]["cash"], self.balance(self.safe.cash_account))
		self.assertEqual((doc.cash_left, self.balance(drawer)), (500, 500))
		self.assertEqual(self.balance(self.safe.cash_account), -500 + 100 + 240)
		self.assertEqual(self.balance(self.drawers[0].difference_account), 10)
		self.assertEqual((self.balance(self.store_card), self.balance(self.card_account)), (100, 100))
		self.assertEqual((self.balance(self.office_cash), self.balance(other)), (0, 0))
		merged = frappe.get_doc("Sales Invoice", frappe.db.get_value("POS Invoice", sale.name, "consolidated_invoice"))
		self.assertEqual((merged.rms_treasury, merged.account_for_change_amount), (self.drawers[0].name, drawer))
		accounts = [row.account for row in merged.payments]
		merged.is_consolidated = 0  # The Master receives the invoice without this flag.
		with patch("arab_streaming.streaming.context.replay_source", return_value="branch"):
			merged.set_account_for_mode_of_payment()
		self.assertEqual((merged.rms_treasury, [row.account for row in merged.payments]), (self.drawers[0].name, accounts))
		self.assertIn(drawer, accounts)
		self.close(session, 740, 100, 100, deposit_amount=240)  # A retried close posts nothing more.
		self.assertEqual(self.balance(drawer), 500)

		frappe.set_user("Administrator")
		frappe.db.set_value("POS User", {"user": self.cashiers[1]}, "can_view_expected_amounts", 1)
		self.at(0, cashier=1)
		self.assertEqual(pos.get_bootstrap(self.store.name)["drawer"]["carried"], 500)
		second = pos.open_session(self.store.name, frappe.as_json({self.cash: 480}))["name"]
		self.assertEqual((self.balance(drawer), self.balance(self.drawers[0].difference_account)), (480, 30))
		self.at(1, cashier=0)
		pos.open_session(self.store.name)
		self.at(0, cashier=1)
		doc = self.close(second, 480)
		self.assertEqual((doc.cash_left, doc.closing_journal, self.balance(drawer)), (480, None, 480))

	def test_queued_close_frees_the_drawer_before_consolidation(self):
		self.at(0)
		first = pos.open_session(self.store.name, frappe.as_json({self.cash: 500}))["name"]
		sale = self.sell(1, [(self.cash, 100)])
		self.assertNotIn("expected", retail_register.balances(self.store.name)[0])
		result = pos.close_session(first, frappe.as_json({self.cash: 600, self.card: 0, self.wallet: 0}),
			deposit_amount=100, background=1)
		self.assertEqual((result["status"], result["queued"]), ("Closing", True))
		boot = pos.get_bootstrap(self.store.name)
		self.assertIsNone(boot["session"])
		self.assertEqual([row["name"] for row in boot["pending_closings"]], [first])
		self.assertNotIn("carried", boot["drawer"])
		second = pos.open_session(self.store.name, frappe.as_json({self.cash: 500}))["name"]
		self.assertNotEqual(second, first)
		# The handover is posted at the count, so an unchanged opening count posts no difference.
		# The sale reaches the drawer account only with consolidation.
		self.assertIsNone(frappe.db.get_value("Cashier Session", second, "opening_journal"))
		self.assertEqual(self.balance(self.drawers[0].cash_account), 400)
		self.sell(1, [(self.cash, 100)])
		pos.finish_queued_closing(first)
		doc = frappe.get_doc("Cashier Session", first)
		self.assertEqual((doc.status, doc.cash_left), ("Closed", 500))
		self.assertEqual(self.balance(self.drawers[0].cash_account), 500)
		self.assertTrue(frappe.db.get_value("POS Invoice", sale.name, "consolidated_invoice"))
		self.assertEqual(frappe.db.get_value("Cashier Session", second, "status"), "Open")

	def test_setup_rules_and_shifts_without_a_drawer(self):
		with self.assertRaisesRegex(frappe.ValidationError, "already belongs"):
			self.new_treasury("Drawer 3", treasury_type="Cashier Drawer", main_safe=self.safe.name, cash_account=self.drawers[0].cash_account)
		with self.assertRaisesRegex(frappe.ValidationError, "cash always uses"):
			self.new_treasury("Drawer 3", treasury_type="Cashier Drawer", main_safe=self.safe.name,
				cash_account=self.office_cash, accounts=[dict(mode_of_payment=self.cash, account=self.office_cash)])
		with self.assertRaisesRegex(frappe.ValidationError, "Main Safe"):
			self.new_treasury("Drawer 3", treasury_type="Cashier Drawer")
		self.store.append("pos_devices", dict(device_name="Counter 3", treasury=self.drawers[0].name))
		with self.assertRaisesRegex(frappe.ValidationError, "its own drawer"):
			self.store.save()
		self.store.reload()
		self.store.pos_devices[1].register_id = "d-01-1"
		with self.assertRaisesRegex(frappe.ValidationError, "already used"):
			self.store.save()
		self.store.reload()
		self.at(0)
		session = pos.open_session(self.store.name)["name"]
		frappe.set_user("Administrator")
		self.store.pos_devices[0].enabled = 0
		with self.assertRaisesRegex(frappe.ValidationError, session):
			self.store.save()
		self.at(0)
		self.close(session, 0)
		frappe.set_user("Administrator")
		self.store.reload()
		self.store.set("pos_devices", [])
		self.store.save()
		self.at(None)
		legacy = pos.open_session(self.store.name)["name"]
		sale = self.sell(1, [(self.cash, 100)])
		loose = self.live()["drawers"][-1]
		self.assertEqual((loose["name"], loose["session"], loose["cash"]), (None, legacy, 100))
		self.assertEqual((sale.rms_treasury, sale.payments[0].account), (None, self.office_cash))
		self.assertIsNone(self.close(legacy, 100).closing_journal)
		self.assertEqual(self.balance(self.office_cash), 100)
