import unittest
from types import SimpleNamespace
from unittest.mock import patch

import frappe

from rms import streaming_costing as costing


class Doc(SimpleNamespace):
	def get(self, key, default=None):
		return getattr(self, key, default)

	def set(self, key, value):
		setattr(self, key, value)

	def get_doc_before_save(self):
		return self.get("previous")


def role(name, source=None):
	return (
		patch.dict(frappe.conf, {"arab_streaming_site_role": name}),
		patch("arab_streaming.streaming.context.replay_source", return_value=source),
	)


class TestStreamingCosting(unittest.TestCase):
	def run_as(self, name, source, method, *args):
		conf, replay = role(name, source)
		with conf, replay:
			return method(*args)

	def test_hooks_are_registered(self):
		events = frappe.get_hooks("doc_events")
		for doctype in ("Sales Invoice", "Stock Entry"):
			self.assertIn("rms.streaming_costing.value_on_master", events[doctype]["before_validate"])
			self.assertIn(
				"rms.streaming_costing.keep_master_values", events[doctype]["before_update_after_submit"]
			)

	def test_master_drops_every_cost_sent_by_a_slave(self):
		for doctype, fields in costing.SOURCE_COSTS.items():
			doc = Doc(doctype=doctype, items=[Doc(rate=20, **dict.fromkeys(fields, 999))])
			self.run_as("Master", "peer", costing.value_on_master, doc)
			self.assertEqual({doc.items[0].get(field) for field in fields}, {0})
			self.assertEqual(doc.items[0].rate, 20)

	def test_documents_entered_on_a_site_keep_their_costs(self):
		for name, source in (("Master", None), ("Slave", "peer"), ("Slave", None)):
			doc = Doc(doctype="Stock Entry", items=[Doc(basic_rate=7)])
			self.run_as(name, source, costing.value_on_master, doc)
			self.assertEqual(doc.items[0].basic_rate, 7)

	def consolidated(self, adjustment=22.8, change=0, consolidated=1):
		return Doc(
			is_consolidated=consolidated,
			company="C",
			rounding_adjustment=adjustment,
			change_amount=change,
			flags=frappe._dict(),
			items=[Doc(pos_invoice="A"), Doc(pos_invoice="B"), Doc(pos_invoice="B")],
		)

	def receive(self, invoice, receipts, source="peer"):
		rows = [frappe._dict(rounding_adjustment=a, change_amount=c) for a, c in receipts]
		with patch("frappe.get_all", return_value=rows):
			self.run_as("Master", source, costing.keep_consolidated_payable, invoice)
		return invoice.flags

	def test_merged_invoice_keeps_the_sum_of_its_receipts(self):
		flags = self.receive(self.consolidated(change=30), [(22.5, 30), (0.3, 0)])
		self.assertTrue(flags.is_consolidated and flags.keep_change_amount)

	def test_marker_is_ignored_outside_a_replay_and_on_ordinary_invoices(self):
		self.assertFalse(self.receive(self.consolidated(), [(22.8, 0), (0, 0)], source=None))
		self.assertFalse(self.receive(self.consolidated(consolidated=0), []))

	def test_marker_is_refused_when_receipts_disagree(self):
		for invoice, receipts in (
			(self.consolidated(), [(22.8, 0)]),
			(self.consolidated(adjustment=50), [(22.8, 0), (0, 0)]),
			(self.consolidated(change=99), [(22.8, 0), (0, 0)]),
		):
			with self.assertRaises(frappe.ValidationError):
				self.receive(invoice, receipts)

	def test_later_events_keep_the_master_cost_and_accept_the_status(self):
		previous = Doc(is_consolidated=1, rounded_total=149, items=[Doc(name="r", incoming_rate=10)])
		doc = Doc(
			doctype="Sales Invoice", previous=previous, is_consolidated=1, rounded_total=149,
			status="Credit Note Issued", items=[Doc(name="r", incoming_rate=0)],
		)
		self.run_as("Master", "peer", costing.keep_master_values, doc)
		self.assertEqual((doc.items[0].incoming_rate, doc.status), (10, "Credit Note Issued"))

	def test_invoice_received_before_the_marker_keeps_its_posted_totals(self):
		previous = Doc(is_consolidated=0, rounded_total=148, items=[])
		doc = Doc(doctype="Sales Invoice", previous=previous, is_consolidated=1, rounded_total=149, items=[])
		self.run_as("Master", "peer", costing.keep_master_values, doc)
		self.assertEqual((doc.is_consolidated, doc.rounded_total), (0, 148))

	def test_blank_tax_currency_is_kept_for_the_same_account_only(self):
		for account, expected in (("GST", None), ("OTHER", "EGP")):
			previous = Doc(taxes=[Doc(name="t", account_head="GST", account_currency=None)])
			invoice = Doc(taxes=[Doc(name="t", account_head=account, account_currency="EGP")])
			costing.keep_blank_tax_currency(invoice, previous)
			self.assertEqual(invoice.taxes[0].account_currency, expected)
