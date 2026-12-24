from unittest import TestCase
from unittest.mock import patch

import frappe

from rms import tender_change

CASH = {"Cash"}


def sale(*payments, change=0):
	rows = [frappe._dict(name=str(i), mode_of_payment=mode, amount=amount, base_amount=amount)
		for i, (mode, amount) in enumerate(payments)]
	paid = sum(row.amount for row in rows)
	return frappe._dict(payments=rows, company="C", conversion_rate=1, paid_amount=paid, base_paid_amount=paid,
		change_amount=change, base_change_amount=change)


@patch("rms.treasury.is_cash", lambda mode: mode in CASH)
@patch("rms.treasury.invoice_account", lambda mode, company, drawer=None: mode + " account")
@patch("rms.tender_change.frappe.get_cached_value", lambda *args: "Bank")
class TestTenderChange(TestCase):
	def test_moves_the_tender_and_its_account(self):
		invoice = sale(("Cash", 132))
		tender_change.apply(invoice, {"0": "Credit Card"})
		row = invoice.payments[0]
		self.assertEqual((row.mode_of_payment, row.account, row.amount), ("Credit Card", "Credit Card account", 132))

	def test_leaving_cash_drops_the_change(self):
		invoice = sale(("Cash", 200), change=68)
		net = tender_change.net_tender(invoice)
		tender_change.apply(invoice, {"0": "Credit Card"})
		self.assertEqual((invoice.payments[0].amount, invoice.paid_amount, invoice.change_amount), (132, 132, 0))
		self.assertEqual(tender_change.net_tender(invoice), net)

	def test_moving_to_cash_keeps_the_amounts(self):
		invoice = sale(("Credit Card", 132))
		tender_change.apply(invoice, {"0": "Cash"})
		self.assertEqual((invoice.payments[0].amount, invoice.change_amount), (132, 0))

	def test_change_stays_while_cash_covers_it(self):
		invoice = sale(("Cash", 100), ("Credit Card", 50), change=18)
		tender_change.apply(invoice, {"1": "Cash"})
		self.assertEqual(([row.amount for row in invoice.payments], invoice.change_amount), ([100, 50], 18))
