import frappe
from frappe.printing.doctype.network_printer_settings.network_printer_settings import NetworkPrinterSettings


class RMSNetworkPrinterSettings(NetworkPrinterSettings):
	@frappe.whitelist()
	def get_printers_list(self, ip: str = "127.0.0.1", port: int = 631):
		if self.get("rms_delivery_channel") in ("Browser print dialog", "Workstation USB"):
			self.check_permission("write")
			return [self.printer_name or self.rms_delivery_channel]
		return super().get_printers_list(ip, port)

	def before_validate(self):
		# Frappe requires a printer_name even for a browser-resolved queue.
		if self.get("rms_delivery_channel") in ("Browser print dialog", "Workstation USB") and not self.printer_name:
			self.printer_name = self.rms_delivery_channel

