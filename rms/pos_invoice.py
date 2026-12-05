"""POS Invoice controller compatibility for Frappe 15."""

from erpnext.accounts.doctype.pos_invoice.pos_invoice import POSInvoice
from erpnext.accounts.doctype.sales_invoice.sales_invoice import SalesInvoice
import frappe
from frappe.utils import flt

from rms.pos_rounding import POSInvoiceRoundingMixin


class RMSPOSInvoice(POSInvoiceRoundingMixin, POSInvoice):
    def validate_change_amount(self):
        if self.is_return and self.flags.rms_account_return:
            self.change_amount = self.base_change_amount = 0
            return
        super().validate_change_amount()

    def validate_loyalty_transaction(self):
        from rms.api import retail_loyalty

        if retail_loyalty.managed(self) and self.flags.rms_loyalty_validated:
            return
        super().validate_loyalty_transaction()

    def _run_loyalty_event(self, native, event):
        from rms.api import retail_loyalty

        if not retail_loyalty.managed(self):
            return native()
        # Native returns delete all source ledger entries. Preserve their lots and
        # record the proportional earning and redemption reversals on this invoice.
        program, redeem = self.loyalty_program, self.redeem_loyalty_points
        self.loyalty_program, self.redeem_loyalty_points = None, 0
        try:
            native()
        finally:
            self.loyalty_program, self.redeem_loyalty_points = program, redeem
        event(self)

    def on_submit(self):
        from rms.api.retail_loyalty import post

        self._run_loyalty_event(super().on_submit, post)

    def on_cancel(self):
        from rms.api.retail_loyalty import cancel

        self._run_loyalty_event(super().on_cancel, cancel)

class RetailStockPostingMixin:
    def update_stock_ledger(self, allow_negative_stock=False):
        if self.is_consolidated and self.flags.is_consolidated and not self.is_return and self.items:
            sources = {row.pos_invoice for row in self.items}
            if all(sources):
                retail_sources = frappe.get_all("POS Invoice", filters={
                    "name": ["in", list(sources)], "docstatus": 1,
                    "rms_retail_session": ["is", "set"], "rms_retail_key": ["is", "set"],
                }, pluck="name")
                allow_negative_stock = allow_negative_stock or sources == set(retail_sources)
        return super().update_stock_ledger(allow_negative_stock=allow_negative_stock)


class RMSConsolidatedSalesInvoice(RetailStockPostingMixin, SalesInvoice):
    def make_loyalty_point_redemption_gle(self, gl_entries):
        start = len(gl_entries)
        super().make_loyalty_point_redemption_gle(gl_entries)
        if self.is_consolidated and self.currency != self.company_currency and self.conversion_rate:
            # v15 puts the base redemption value into both transaction-currency columns.
            for row in gl_entries[start:]:
                for side in ("debit", "credit"):
                    row[side + "_in_transaction_currency"] = flt(row.get(side)) / self.conversion_rate
