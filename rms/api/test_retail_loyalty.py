"""End-to-end points, funds and idempotency on the seeded retail test site."""

import unittest
from uuid import uuid4

import frappe
from frappe.utils import nowdate

from rms.api import pos, retail_credit, retail_invoice, retail_loyalty
from rms.pos_rounding import round_pos_payable


class TestRetailLoyalty(unittest.TestCase):
    def test_partial_return_restores_points_and_caps_tender(self):
        if not frappe.conf.get("allow_tests") or not frappe.db.exists(
            "Store", "Retail Demo Store"
        ):
            self.skipTest("Requires the seeded retail test site")
        user = frappe.session.user
        frappe.set_user("Administrator")
        self.addCleanup(frappe.set_user, user)
        self.addCleanup(frappe.db.rollback)
        store = "Retail Demo Store"
        shift = pos.get_user_session(store)
        if not shift:
            pos.open_session(store)
            shift = pos.get_user_session(store)
        profile = frappe.get_doc("POS Profile", shift.pos_profile)
        cash = next(
            row
            for row in profile.payments
            if frappe.get_cached_value("Mode of Payment", row.mode_of_payment, "type")
            == "Cash"
        )
        cash.db_set("allow_in_returns", 1)
        company = frappe.get_doc("Company", profile.company)
        program = frappe.get_doc(
            dict(
                doctype="Loyalty Program",
                loyalty_program_name="Register test " + uuid4().hex[:8],
                from_date=nowdate(),
                company=company.name,
                expense_account=company.default_expense_account,
                cost_center=company.cost_center,
                conversion_factor=2,
                collection_rules=[dict(tier_name="Member", collection_factor=3)],
            )
        ).insert()
        customer = frappe.copy_doc(frappe.get_doc("Customer", profile.customer))
        customer.customer_name = "Register member " + uuid4().hex[:8]
        customer.loyalty_program = program.name
        customer.insert()
        reason = (
            frappe.get_doc(
                dict(
                    doctype="POS Action Reason",
                    reason="Loyalty return " + uuid4().hex[:8],
                    applies_to="Return",
                    enabled=1,
                )
            )
            .insert()
            .name
        )

        def sale(qty, points):
            cart = dict(
                client_id=str(uuid4()),
                store=store,
                brand="Retail Demo",
                order_type="Demo Counter Sale",
                customer=customer.name,
                lines=[dict(key="water", product="Demo Bottled Water", qty=qty)],
                loyalty_program=program.name,
                loyalty_points=points,
                loyalty_value=points * 2,
            )
            total = float(round_pos_payable(retail_invoice.quote(cart)["total"]))
            rows = [
                dict(
                    mode_of_payment=cash.mode_of_payment,
                    amount=max(0, total - points * 2),
                )
            ]
            rows = [row for row in rows if row["amount"]]
            result = retail_invoice.save(cart, rows, expected_total=total)
            self.assertEqual(
                retail_invoice.save(cart, rows, expected_total=total), result
            )
            return frappe.get_doc("POS Invoice", result["pos_invoice"])

        def balance():
            return retail_loyalty.offer(customer.name, profile)["balance"]

        earned = sale(4, 0)
        self.assertEqual(balance(), int(earned.base_grand_total / 3))
        initial = balance()
        with self.assertRaises(frappe.ValidationError):
            sale(6, initial + 1)
        invoice = sale(2, 3)
        self.assertEqual(
            balance(), initial - 3 + int((invoice.base_grand_total - 6) / 3)
        )
        self.assertEqual(invoice.outstanding_amount, 0)
        sale_gl = retail_credit.post_individual_invoice(invoice)
        self.assertEqual(sale_gl.outstanding_amount, 0)
        tenders, points = [], []
        for _ in range(2):
            args = dict(
                source_pos_invoice=invoice.name,
                items=[dict(source_pos_invoice_item=invoice.items[0].name, qty=1)],
                action_reason=reason,
            )
            plan = pos.preview_pos_return(**args)
            req = dict(**args, payments=plan["payments"], request_id=str(uuid4()))
            result = pos.request_pos_return(**req)
            self.assertEqual(
                pos.request_pos_return(**req)["return_pos_invoice"],
                result["return_pos_invoice"],
            )
            note = frappe.get_doc("POS Invoice", result["return_pos_invoice"])
            self.assertEqual(note.loyalty_points, -plan["loyalty_points"])
            self.assertEqual(note.outstanding_amount, 0)
            tenders.append(plan["refund_payment"])
            points.append(plan["loyalty_points"])
            self.assertEqual(
                retail_credit.post_individual_invoice(note).outstanding_amount, 0
            )
        self.assertEqual(balance(), initial)
        self.assertEqual(sum(points), 3)
        self.assertEqual(sum(tenders), invoice.rounded_total - 6)
