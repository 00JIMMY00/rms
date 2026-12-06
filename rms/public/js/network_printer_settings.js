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
	const usb = ["Workstation USB", "Browser print dialog"].includes(frm.doc.rms_delivery_channel);
	frm.toggle_display(["printer_name", "server_ip", "port"], !usb);
	if (usb) frm.set_df_property("printer_name", "options", [frm.doc.printer_name || frm.doc.rms_delivery_channel]);
}
