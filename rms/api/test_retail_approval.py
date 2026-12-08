"""Transaction-scoped regression tests for retail approval credentials and posting."""

from copy import deepcopy
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

import frappe
from frappe.utils import add_to_date, now_datetime

from rms import retail_approval
from rms.api import pos, retail_invoice, retail_return
from rms.approval_notifications import get_approval_details


class TestRetailApproval(TestCase):
	def setUp(self):
		if not frappe.flags.in_test or not frappe.db.exists("Selling Product", "Demo Bottled Water"):
			self.skipTest("Requires the retail demo test fixture")
		self.addCleanup(frappe.set_user, frappe.session.user)
		self.addCleanup(frappe.db.rollback)
		self.enterContext(patch.object(frappe.db, "commit"))
		frappe.set_user("Administrator")
		self.store = "Retail Demo Store"
		if not pos.get_user_session(self.store):
			pos.open_session(self.store)
		self.session = pos.get_user_session(self.store)
		self.cash = next(
			r.mode_of_payment
			for r in self.session.payments
			if frappe.get_cached_value("Mode of Payment", r.mode_of_payment, "type") == "Cash"
		)
		self.operator = pos.get_active_pos_user("Administrator")
		frappe.db.set_value(
			"POS User",
			self.operator,
			dict(
				can_apply_manual_discount=0,
				can_request_returns=0,
				can_return_without_invoice=0,
				is_authorizer=1,
			),
		)
		self.user = "retail-approval-" + uuid4().hex[:12] + "@example.invalid"
		frappe.get_doc(
			dict(
				doctype="User",
				email=self.user,
				first_name="Authorizer",
				send_welcome_email=0,
				roles=[dict(role="POS Cashier")],
			)
		).insert()
		self.authorizer = frappe.get_doc(
			dict(
				doctype="POS User",
				user=self.user,
				enabled=1,
				is_authorizer=1,
				stores=[dict(store=self.store)],
			)
		).insert()
		frappe.set_user(self.user)
		retail_approval.set_my_password("موافقة")
		frappe.set_user("Administrator")
		retail_approval.bind_card(self.authorizer.name, "demo-card")
		self.cart = dict(
			store=self.store,
			brand="Retail Demo",
			order_type="Demo Counter Sale",
			client_id=str(uuid4()),
			lines=[dict(key="water", product="Demo Bottled Water", qty=2)],
			pendingDiscount=dict(type="Percentage", value=10, reason="Customer discount"),
		)

	def proof(self, prompt, method, **fields):
		return dict(operation_hash=prompt["operation_hash"], approver=self.user, method=method, **fields)

	def test_card_discount_hold_fast_checkout_and_replay(self):
		prompt = retail_invoice.review_discount(self.cart)
		self.assertIn(self.user, [r["user"] for r in prompt["approvers"]])
		self.assertNotIn("Administrator", [r["user"] for r in prompt["approvers"]])
		self.assertCountEqual(
			next(r["methods"] for r in prompt["approvers"] if r["user"] == self.user),
			["Barcode", "OTP", "Password"],
		)
		self.assertFalse(retail_approval.candidates("Unassigned store", self.user))
		with self.assertRaises(frappe.ValidationError):
			retail_invoice.save(self.cart, fast_payment_method=self.cash)
		proof = self.proof(prompt, "Barcode", pwd="demo-card")
		retail_approval.bind_card(self.authorizer.name, "replacement")
		with self.assertRaisesRegex(frappe.ValidationError, "Incorrect"):
			retail_invoice.review_discount(self.cart, proof)
		proof["pwd"] = "replacement"
		self.cart["discountApproval"] = retail_invoice.review_discount(self.cart, proof)["approval"]
		grant = self.cart["discountApproval"]
		self.assertEqual(retail_invoice.review_discount(self.cart), {"approval": grant})
		changed = deepcopy(self.cart)
		changed["lines"][0]["qty"] += 1
		with self.assertRaisesRegex(frappe.ValidationError, "authorizer approval"):
			retail_invoice.save(changed)
		with self.assertRaisesRegex(frappe.ValidationError, "operation changed"):
			retail_invoice.review_discount(changed, proof)
		self.authorizer.db_set("is_authorizer", 0)
		with self.assertRaises(frappe.ValidationError):
			retail_invoice.save(self.cart)
		self.authorizer.db_set("is_authorizer", 1)
		cart = retail_invoice.load(retail_invoice.save(self.cart)["name"])
		invoice = retail_invoice.save(cart, fast_payment_method=self.cash)["pos_invoice"]
		self.assertEqual(retail_invoice.save(cart, fast_payment_method=self.cash)["pos_invoice"], invoice)
		self.assertEqual(
			frappe.db.get_value("Approval Challenge", grant, ["status", "retail_result"]),
			("Consumed", invoice),
		)

	def test_direct_discount_and_limit_with_no_available_authorizer(self):
		frappe.db.set_value(
			"POS User", self.operator, dict(can_apply_manual_discount=1, max_manual_discount_percent=10)
		)
		self.assertEqual(retail_invoice.review_discount(self.cart), {"approval": None})
		self.assertGreater(retail_invoice.quote(self.cart)["discount"], 0)
		self.cart["pendingDiscount"]["value"] = 11
		self.authorizer.db_set("enabled", 0)
		self.assertNotIn(
			self.user, [r["user"] for r in retail_invoice.review_discount(self.cart)["approvers"]]
		)
		with self.assertRaises(frappe.ValidationError):
			retail_invoice.prepare_checkout_receipt(self.cart, payment_method=self.cash)

	def test_password_lockout_and_duplicate_card(self):
		self.authorizer.reload().save()
		prompt = retail_invoice.review_discount(self.cart)
		for _ in range(5):
			with self.assertRaisesRegex(frappe.ValidationError, "Incorrect approval credential"):
				retail_invoice.review_discount(self.cart, self.proof(prompt, "Password", pwd="wrong"))
		with self.assertRaisesRegex(frappe.ValidationError, "Too many attempts"):
			retail_invoice.review_discount(self.cart, self.proof(prompt, "Password", pwd="موافقة"))
		with self.assertRaisesRegex(frappe.ValidationError, "already assigned"):
			retail_approval.bind_card(self.operator, "demo-card")

	def test_receiptless_password_then_retry(self):
		self.cart.pop("pendingDiscount")
		profile = frappe.get_doc("POS Profile", self.session.pos_profile)
		next(r for r in profile.payments if r.mode_of_payment == self.cash).db_set("allow_in_returns", 1)
		self.cart.update(customer=profile.customer, receiptlessReturn=True)
		quote = retail_return.preview(self.cart)
		args = dict(
			cart=self.cart,
			outcome="Refund",
			method=self.cash,
			expected_total=quote["amount"],
			expected_quote=quote["quote_hash"],
		)
		prompt = retail_return.submit(**args)
		result = retail_return.submit(**args, approval=self.proof(prompt, "Password", pwd="موافقة"))
		self.assertEqual(result, retail_return.submit(**args))
		invoice = result if isinstance(result, str) else result["pos_invoice"]
		self.assertTrue(frappe.db.get_value("POS Invoice", invoice, "is_return"))
		self.assertEqual(
			frappe.db.get_value("Approval Challenge", {"retail_result": invoice}, "approver"), self.user
		)

	def test_invoiced_return_notification_expiry_resend_and_replay(self):
		self.cart.pop("pendingDiscount")
		profile = frappe.get_doc("POS Profile", self.session.pos_profile)
		next(r for r in profile.payments if r.mode_of_payment == self.cash).db_set("allow_in_returns", 1)
		invoice = retail_invoice.save(self.cart, fast_payment_method=self.cash)["pos_invoice"]
		reason = frappe.get_doc(
			dict(
				doctype="POS Action Reason",
				reason="Return " + uuid4().hex[:8],
				applies_to="Return",
				enabled=1,
			)
		).insert()
		items = [dict(source_pos_invoice_item=frappe.get_doc("POS Invoice", invoice).items[0].name, qty=1)]
		quote = pos.preview_pos_return(invoice, items, reason.name)
		args = dict(
			source_pos_invoice=invoice,
			action_reason=reason.name,
			items=items,
			payments=quote["payments"],
			request_id=str(uuid4()),
		)
		prompt = pos.request_pos_return(**args, retail_approval_request={})
		request = self.proof(prompt, "OTP", send=True)
		delivery = pos.request_pos_return(**args, retail_approval_request=request)
		self.assertNotIn("code", delivery)
		self.assertEqual(
			delivery["name"],
			pos.request_pos_return(**args, retail_approval_request=dict(request, resend=True))["name"],
		)
		frappe.db.set_value(
			"Approval Challenge", delivery["name"], "creation", add_to_date(now_datetime(), minutes=-2)
		)
		new = pos.request_pos_return(**args, retail_approval_request=dict(request, resend=True))
		self.assertEqual(frappe.db.get_value("Approval Challenge", delivery["name"], "status"), "Revoked")
		frappe.db.set_value(
			"Approval Challenge", new["name"], "expires_at", add_to_date(now_datetime(), minutes=-1)
		)
		with self.assertRaisesRegex(frappe.ValidationError, "current approval code"):
			pos.request_pos_return(**args, retail_approval_request=self.proof(prompt, "OTP", pwd="000000"))
		new = pos.request_pos_return(**args, retail_approval_request=request)
		notice = frappe.db.get_value(
			"Notification Log", {"document_name": new["name"]}, ["name", "for_user", "title"], as_dict=True
		)
		self.assertEqual(notice.for_user, self.user)
		with self.assertRaises(frappe.PermissionError):
			get_approval_details(notification_name=notice.name)
		frappe.set_user(self.user)
		code = get_approval_details(notification_name=notice.name)["code"]
		self.assertRegex(code, r"^\d{6}$")
		self.assertIn(code, notice.title)
		frappe.set_user("Administrator")
		result = pos.request_pos_return(**args, retail_approval_request=self.proof(prompt, "OTP", pwd=code))
		self.assertEqual(pos.request_pos_return(**args)["name"], result["name"])
		self.assertEqual(
			frappe.db.get_value("Approval Challenge", new["name"], "retail_result"),
			result["return_pos_invoice"],
		)
