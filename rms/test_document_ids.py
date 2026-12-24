from unittest.mock import patch

import frappe
from frappe.tests.utils import FrappeTestCase
from frappe.utils import getdate

from rms import document_ids

TODAY = "2026-12-24"


class TestDocumentIds(FrappeTestCase):
	def name_of(self, doc, role="Slave", abbreviation="MAADI", replay=False):
		values = {("Store", "Store-1"): abbreviation}
		with patch.dict(frappe.local.conf, {"arab_streaming_site_role": role}), \
			patch("rms.document_ids.nowdate", return_value=TODAY), \
			patch("rms.document_ids.resolve_branch", return_value={"BR"}), \
			patch("rms.document_ids.next_sequence", return_value="0001"), \
			patch("arab_streaming.streaming.context.replay_source", return_value=replay), \
			patch("rms.document_ids.frappe.db.get_value",
				side_effect=lambda dt, key, field=None: values.get((dt, key), "Store-1") if field else "Store-1"):
			document_ids.autoname(doc)
		return doc.name

	def doc(self, doctype, **values):
		return frappe._dict(doctype=doctype, name="BR-HASH-WR-SITE-X-00001", **values)

	def test_slave_documents_read_as_store_type_date_and_number(self):
		day = getdate(TODAY).strftime("%d%m%Y")
		for doctype, code in document_ids.TYPE_CODES.items():
			with self.subTest(doctype):
				self.assertEqual(self.name_of(self.doc(doctype, store="Store-1")), f"MAADI-{code}-{day}-0001")

	def test_every_streamed_transaction_has_a_type_code(self):
		from rms.streaming_policy import ERP_TRANSACTIONS, RMS_OPERATIONS

		self.assertEqual(set(document_ids.TYPE_CODES), set(ERP_TRANSACTIONS + RMS_OPERATIONS))
		self.assertEqual(len(set(document_ids.TYPE_CODES.values())), len(document_ids.TYPE_CODES))

	def test_other_writers_and_stores_without_abbreviation_keep_their_names(self):
		for options in ({"role": "Master"}, {"role": None}, {"abbreviation": None}, {"replay": True}):
			with self.subTest(**options):
				self.assertEqual(self.name_of(self.doc("POS Invoice"), **options), "BR-HASH-WR-SITE-X-00001")
		self.assertEqual(self.name_of(self.doc("Customer")), "BR-HASH-WR-SITE-X-00001")

	def test_readable_naming_runs_after_arab_streaming(self):
		handlers = frappe.get_doc_hooks()["*"]["autoname"]
		self.assertLess(
			handlers.index("arab_streaming.streaming.naming.fixed_series_autoname"),
			handlers.index("rms.document_ids.autoname"),
		)
