frappe.listview_settings["Print Dispatch Job"] = {
	add_fields: ["status", "spool_job_id"],
	get_indicator(doc) {
		const submitted = ["Submitted", "Sent to printer"].includes(doc.status);
		const color = doc.status === "Printed" ? "green" : "orange";
		return [submitted ? __("Submitted · output unverified") : __(doc.status), color, "status,=," + doc.status];
	},
	refresh(list) {
		const names = list.data.filter(doc => doc.spool_job_id && ["Submitted", "Sent to printer"].includes(doc.status))
			.slice(0, 20).map(doc => doc.name);
		const request = {};
		list.rmsSpoolerRequest = request;
		if (!names.length) return;
		frappe.call({
			method: "rms.api.print_spooler.status", args: { names }, silent: true,
			callback({ message }) {
				if (!message || list.rmsSpoolerRequest !== request) return;
				list.$result.find(".list-row-checkbox").each((_index, checkbox) => {
					const status = message[decodeURIComponent(checkbox.dataset.name)];
					if (!status) return;
					const pill = $(checkbox).closest(".list-row-container").find('.indicator-pill[data-filter^="status,=,"]');
					pill.removeClass("orange green").addClass(status.color).attr("title", [status.label, status.detail].filter(Boolean).join(" · "));
					pill.find("span").text(status.label);
				});
			},
		});
	},
	onload(list) {
		list.page.add_inner_button(__("Workstation USB history"), () => {
			window.location.assign("/retail-pos/settings/devices#usb-print-history");
		});
	},
};
