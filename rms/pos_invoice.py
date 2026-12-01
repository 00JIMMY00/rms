"""POS Invoice controller compatibility for Frappe 15."""

from erpnext.accounts.doctype.pos_invoice.pos_invoice import POSInvoice

from rms.pos_rounding import POSInvoiceRoundingMixin


class RMSPOSInvoice(POSInvoiceRoundingMixin, POSInvoice):
	def validate_change_amount(self):
		if self.is_return and self.flags.rms_account_return:
			self.change_amount = self.base_change_amount = 0
			return
		super().validate_change_amount()
