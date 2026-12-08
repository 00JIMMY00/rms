frappe.listview_settings["Network Printer Settings"] = {
	onload(listview) {
		if (frappe.model.can_read("POS Printer Links")) {
			listview.page.add_inner_button(__("POS Printer Links"), () =>
				frappe.set_route("Form", "POS Printer Links", "POS Printer Links")
			);
		}
	},
};
