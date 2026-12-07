frappe.ui.form.on("Network Printer Settings", {
	refresh: display_channel,
	rms_delivery_channel(frm) {
		display_channel(frm);
		if (["Workstation USB", "Browser print dialog"].includes(frm.doc.rms_delivery_channel)) {
			if (!frm.doc.printer_name) frm.set_value("printer_name", frm.doc.rms_delivery_channel);
		} else {
			if (["Workstation USB", "Browser print dialog"].includes(frm.doc.printer_name)) frm.set_value("printer_name", "");
			frm.trigger("connect_print_server");
		}
	},
});

function display_channel(frm) {
	const channel = frm.doc.rms_delivery_channel;
	const local = ["Workstation USB", "Browser print dialog"].includes(channel);
	frm.toggle_display(["printer_name", "server_ip", "port"], !local);
	if (local) frm.set_df_property("printer_name", "options", [frm.doc.printer_name || channel]);
	frm.set_df_property("rms_delivery_channel", "label", __("Connection"));
	frm.set_df_property("printer_name", "label", __("CUPS queue"));
	frm.set_df_property("server_ip", "label", __("CUPS server address"));
	frm.set_df_property("port", "label", __("CUPS port"));
	if (frm.is_new()) return;
	const route = {
		"Workstation USB": __("Receipts use the QZ Tray printer selected in Devices & printing on each workstation."),
		"Browser print dialog": __("The cashier selects the printer in the workstation’s print dialog."),
	}[channel] || __("RMS submits receipts to the CUPS queue configured below.");
	frm.set_intro(route + " " + '<a href="/retail-pos/settings/devices">' + __("Open POS printer selection") + "</a>");
}
