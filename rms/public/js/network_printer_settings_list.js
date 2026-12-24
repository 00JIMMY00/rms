frappe.listview_settings["Network Printer Settings"] = {
	onload(listview) {
		if (frappe.model.can_read("Store")) {
			listview.page.add_inner_button(__("Cashier devices"), () => frappe.set_route("List", "Store"));
		}
	},
};
