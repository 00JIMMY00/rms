frappe.ui.form.on("Print Dispatch Job", {
	refresh(frm) {
		render_printed_slip(frm);
		if (frm.is_new()) return;
		const doc = frm.doc;
		add_dispatch_actions(frm);
		const hints = {
			Submitted: __("The job was handed off for printing. Verify the paper output before requesting a copy."),
			"Check printer": __("Delivery could not be confirmed. Check the paper and the spooler before requesting a copy."),
			"Print dialog requested": __("The dialog opened on the workstation. The browser does not report the chosen printer or whether it printed."),
		};
		const submitted = ["Submitted", "Sent to printer"].includes(doc.status);
		const hint = submitted ? hints.Submitted : hints[doc.status];
		const summary = frm.fields_dict.dispatch_summary.$wrapper.empty();
		if (hint) summary.append($("<p>").text(hint));
		if (submitted) {
			frm.page.set_indicator(__("Submitted · output unverified"), "orange");
			if (doc.spool_job_id) {
				const live = $('<p role="status">').text(__("Checking CUPS job status…")).prependTo(summary);
				const unavailable = () => live.text(__("CUPS status unavailable. Check the spooler using the recorded job ID."));
				frappe.call({
					method: "rms.api.print_spooler.status", args: { names: [doc.name] }, silent: true,
					callback({ message }) {
						const status = message?.[doc.name];
						if (!status) return unavailable();
						live.empty().append($("<span>").addClass("indicator-pill " + status.color).text(status.label));
						if (status.detail) live.append(document.createTextNode(" · " + status.detail));
						if (frm.doc.name === doc.name) frm.page.set_indicator(frappe.utils.escape_html(status.label), status.color);
					},
					error: unavailable,
				});
			}
		}

		const times = $("<p>").addClass("text-muted");
		function duration(label, from, to) {
			if (!from || !to) return;
			const difference = frappe.datetime.str_to_obj(to) - frappe.datetime.str_to_obj(from);
			if (Number.isFinite(difference) && difference >= 0) {
				times.append($("<span>").text(label + " · " + (difference / 1000).toFixed(2) + " s "), $("<br>"));
			}
		}
		duration(__("Queued to latest attempt"), doc.queued_at, doc.started_at);
		duration(__("Latest attempt"), doc.started_at, doc.completed_at);
		if (times.children().length) summary.append(times);

		const timeline = frm.fields_dict.dispatch_timeline.$wrapper.empty();
		let events;
		try {
			events = JSON.parse(doc.attempt_history || "[]");
		} catch {
			events = [];
		}
		if (!Array.isArray(events) || !events.length) return;
		const table = $('<table class="table table-sm"><thead></thead><tbody></tbody></table>');
		const headings = $("<tr>").appendTo(table.find("thead"));
		for (const heading of [__("When"), __("Attempt"), __("Status"), __("Phase"), __("Detail")]) {
			headings.append($('<th scope="col">').text(heading));
		}
		for (const event of events) {
			if (!event || typeof event !== "object") continue;
			const row = $("<tr>").appendTo(table.find("tbody"));
			const status = event.status === "Sent to printer" ? "Submitted" : event.status;
			for (const value of [event.time, event.attempt, __(status || ""), __(event.phase || ""), event.reason || event.user]) {
				row.append($("<td>").text(value ?? "—"));
			}
		}
		timeline.append($("<h5>").text(__("Attempt timeline")), $('<div class="table-responsive">').append(table));
	},
});

function render_printed_slip(frm) {
	const preview = frm.fields_dict.printed_slip_preview.$wrapper.empty();
	const unavailable = __("No saved print image is available for this job.");
	const show_unavailable = () => preview.empty().append($("<p class='text-muted'>").text(unavailable));
	if (!frm.doc.bitmap) {
		show_unavailable();
		if (["Queued", "Printing"].includes(frm.doc.status)) {
			preview.append($("<p>").text(__("Reload this job after it has been prepared.")));
		}
		return;
	}

	const image = $("<img>").attr({
		alt: __("Saved print image for {0}", [frm.doc.name]),
		loading: "lazy",
		decoding: "async",
	}).one("error", () => {
		if (preview[0].contains(image[0])) show_unavailable();
	});
	const caption = $("<figcaption>").text(__("Saved print image. Paper output is unverified."));
	preview.append($("<figure class='rms-printed-slip'>").append(image, caption));
	image.attr("src", "data:image/png;base64," + frm.doc.bitmap);
}

function add_dispatch_actions(frm) {
	for (const item of frm.rms_dispatch_actions || []) item.closest("li").remove();
	frm.rms_dispatch_actions = [];
	if (!["System Manager", "POS Manager"].some(role => frappe.user.has_role(role))) return;
	const name = frm.doc.name;
	const request_id = crypto.randomUUID();
	function add(label, message, method, args, success) {
		const item = frm.page.add_actions_menu_item(label, () => frappe.confirm(message, async () => {
			try {
				const response = await frappe.call({
					method: "rms.api.printing." + method,
					args: { name, ...args() },
					freeze: true,
					freeze_message: label + "…",
				});
				if (response.message) success(response.message);
			} catch (error) {
				// Frappe displays the server message.
			}
		}));
		frm.rms_dispatch_actions.push(item);
	}
	add(__("Reprint"), __("Check the paper first. Reprint replaces any waiting CUPS job and queues a copy of the saved slip."),
		"reprint_job", () => ({ request_id }), job => {
			frappe.show_alert({ message: __("Print job queued"), indicator: "blue" });
			if (job.name === name) frm.reload_doc();
			else frappe.set_route("Form", "Print Dispatch Job", job.name);
		});
	if (frm.doc.status !== "Ignored") {
		add(__("Ignore"), __("Ignore this job and cancel it if it is still waiting in CUPS? The audit record is kept."),
			"ignore_job", () => ({}), () => {
				frappe.show_alert({ message: __("Print job ignored"), indicator: "blue" });
				frm.reload_doc();
			});
	}
	frm.page.show_actions_menu();
}
