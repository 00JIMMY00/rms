frappe.ui.form.on("POS Closing Entry", {
	setup(frm) {
		frappe.realtime.on("rms_pos_closing_failed", ({ name }) => {
			if (cur_frm !== frm || frm.doc.name !== name) return;
			frappe.db.get_value(frm.doctype, name, ["docstatus", "error_message"], (result) => {
				if (cur_frm === frm && frm.doc.name === name && result?.docstatus === 0) {
					frm.doc.error_message = result.error_message;
					show_closing_failure(frm);
				}
			});
		});
	},

	refresh(frm) {
		show_closing_failure(frm);
	},
});

function show_closing_failure(frm) {
	frm.layout.message.find("[data-rms-closing-failure]").closest(".form-message").remove();
	let reason = frm.doc.error_message;
	if (!reason) return;

	if (reason.startsWith("[")) {
		try {
			const messages = JSON.parse(reason);
			if (Array.isArray(messages)) reason = messages.join("<br>");
		} catch {
			// ERPNext also stores plain text.
		}
	}

	const template = document.createElement("template");
	template.innerHTML = reason.replace(/<br\s*\/?>|<\/li>/gi, "\n");
	const details = frappe.utils.escape_html(template.content.textContent.trim()).replace(/\n/g, "<br>");
	if (details) {
		frm.layout.show_message(
			`<div data-rms-closing-failure role="alert"><strong>${__("POS Closing Failed")}</strong><br>${details}</div>`,
			"red"
		);
	}
}
