frappe.ui.form.on("Print Dispatch Job", {
	refresh(frm) {
		if (frm.is_new()) return;
		const doc = frm.doc;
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
