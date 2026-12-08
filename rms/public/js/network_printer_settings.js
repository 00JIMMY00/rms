frappe.ui.form.on("Network Printer Settings", {
	refresh(frm) {
		if (frappe.model.can_read("POS Printer Links")) {
			frm.add_custom_button(__("POS Printer Links"), () =>
				frappe.set_route("Form", "POS Printer Links", "POS Printer Links")
			);
		}
	},
});
