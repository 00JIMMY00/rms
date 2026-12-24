frappe.listview_settings["Selling Product"] = {
	onload(listview) {
		const filterArea = listview.filter_area;
		if (!filterArea?.standard_filters_wrapper) return;

		// `doctype` and `condition` make the list filter on the barcodes child table.
		const field = listview.page.add_field(
			{
				fieldtype: "Data",
				fieldname: "barcode",
				label: __("Barcode"),
				doctype: "Selling Product Barcode",
				condition: "=",
				is_filter: 1,
				onchange() {
					filterArea.debounced_refresh_list_view();
					// The next scan replaces the previous barcode instead of extending it.
					if (field.$input.is(":focus")) field.$input.select();
				},
			},
			filterArea.standard_filters_wrapper
		);
		$(field.wrapper).prependTo(filterArea.standard_filters_wrapper);
		// Clicking into the box must not put the next scan in the middle of the old barcode.
		field.$input.on("click", () => field.$input.select());
	},
};
