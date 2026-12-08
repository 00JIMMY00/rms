frappe.ui.form.on("POS User", {
	refresh(frm) {
		if (!frm.is_new() && frm.doc.is_authorizer && frm.perm[0]?.write) {
			frm.add_custom_button(__("Assign approval card"), () => frappe.prompt([
				{fieldname: "pwd", fieldtype: "Password", label: __("Scan the authorizer’s card"), reqd: 1}
			], ({pwd}) => frappe.call({method: "rms.retail_approval.bind_card", args: {name: frm.doc.name, pwd},
				callback: () => { frm.reload_doc(); frappe.show_alert(__("Approval card assigned")); }
			}), __("Assign approval card")));
		}
		if (!frm.is_new() && frm.perm[0]?.write) frm.add_custom_button(__("Set cashier PIN"), () =>
			frappe.prompt([{fieldname:"pwd", fieldtype:"Password", label:__("Cashier PIN (6–12 digits)"), reqd:1}],
				({pwd}) => frappe.call({method:"rms.cashier_access.set_pin", args:{name:frm.doc.name,pwd},
					callback:()=>frm.reload_doc()}), __("Set cashier PIN")));
	},
	user(frm) {
		const selectedUser = frm.doc.user;
		frm.set_value("roles_summary", "");
		if (!selectedUser) return;

		frm.set_value("roles_summary", __("Loading roles…"));
		frappe.call({
			method: "rms.api.pos.get_pos_user_role_summary",
			args: { user: selectedUser },
			callback: (response) => {
				if (frm.doc.user === selectedUser) {
					frm.set_value("roles_summary", response.message || __("No roles assigned"));
				}
			},
			error: () => {
				if (frm.doc.user === selectedUser) {
					frm.set_value("roles_summary", __("Roles are unavailable. Check the selected user and your POS User access."));
				}
			},
		});
	},
});
