frappe.ui.form.on("Network Printer Settings", {
	refresh(frm) {
		if (frappe.model.can_read("Store")) {
			frm.add_custom_button(__("Cashier devices"), () => frappe.set_route("List", "Store"));
		}
	},
});
