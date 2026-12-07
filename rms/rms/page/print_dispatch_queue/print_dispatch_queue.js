frappe.pages["print-dispatch-queue"].on_page_load = (wrapper) => { wrapper.printQueue = new RMSPrintDispatchQueue(wrapper); };

frappe.pages["print-dispatch-queue"].on_page_show = wrapper => wrapper.printQueue?.watch();

class RMSPrintDispatchQueue {
	constructor(wrapper) {
		this.page = frappe.ui.make_app_page({ parent: wrapper, title: __("Print Jobs"), single_column: true });
		this.page.main.addClass("rms-print-queue-page");
		this.state = { stores: [], store: "", status: "", jobs: [] };
		this.mount();
		this.bind();
		this.load();
		this.watch();
	}

	call(method, args = {}) {
		return new Promise((resolve, reject) => frappe.call({ method: method.includes(".") ? method : `rms.api.printing.${method}`, args,
			callback: (response) => resolve(response.message), error: (error) => reject(error) }));
	}

	escape(value) { return frappe.utils.escape_html(String(value ?? "")); }

	mount() {
		this.page.main.html(`<main class="rms-print-queue-shell">
			<header class="rms-print-queue-header">
				<div class="rms-print-queue-brand"><span class="rms-print-queue-mark">R</span><div><b>RMS Operations</b><small>${__("Back Office")}</small></div></div>
				<div class="rms-print-queue-title"><h1>${__("Print Dispatch Queue")}</h1><p>${__("Track thermal receipts and kitchen tickets.")}</p></div>
				<button class="btn btn-default" data-action="refresh">${__("Refresh")}</button>
			</header>
			<section class="rms-print-queue-summary">
				<div><span>${__("Jobs shown")}</span><strong data-count="all">0</strong></div>
				<div class="is-queued"><span>${__("Queued / Printing")}</span><strong data-count="active">0</strong></div>
				<div class="is-failed"><span>${__("Needs attention")}</span><strong data-count="failed">0</strong></div>
				<div><span>${__("Submitted")}</span><strong data-count="submitted">0</strong></div>
			</section>
			<section class="rms-print-queue-toolbar">
				<label><span>${__("Store")}</span><select data-filter="store"></select></label>
				<label><span>${__("Status")}</span><select data-filter="status">
					<option value="">${__("All statuses")}</option><option>Queued</option><option>Printing</option><option value="Submitted">${__("Submitted")}</option><option>Print dialog requested</option><option>Check printer</option><option>Printed</option><option>Failed</option><option>Cancelled</option><option value="Ignored">${__("Ignored")}</option>
				</select></label>
				<button class="btn btn-primary" data-action="apply">${__("Apply filters")}</button>
			</section>
			<section class="rms-print-queue-table-wrap" data-role="content" aria-live="polite"></section>
		</main>`);
	}

	bind() {
		const root = this.page.main;
		root.on("click", '[data-action="refresh"], [data-action="apply"]', () => {
			this.state.store = root.find('[data-filter="store"]').val() || "";
			this.state.status = root.find('[data-filter="status"]').val() || "";
			this.loadJobs();
		});
		root.on("click", "[data-preview]", async event => {
			const name = event.currentTarget.dataset.preview;
			try {
				const bitmap = await this.call("rms.api.thermal_print.preview", {name});
				const dialog = new frappe.ui.Dialog({title: name, fields: [{fieldtype:"HTML",fieldname:"receipt"}]});
				dialog.fields_dict.receipt.$wrapper.append($("<img>").attr({src:"data:image/png;base64," + bitmap, alt:__("Printed slip")}).css("max-width","100%"));
				dialog.show();
			} catch (e) { this.renderError(e); }
		});
		root.on("click", "[data-copy]", async event => {
			const button = event.currentTarget;
			button.disabled = true;
			button.dataset.request ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
			try {
				await this.call("rms.api.thermal_print.print_copy", {name: button.dataset.copy, request_id: button.dataset.request});
				await this.loadJobs();
			} catch (e) { this.renderError(e); }
		});
		root.on("click", "[data-retry-job]", (event) => this.retry(event.currentTarget.dataset.retryJob));
	}

	async load() {
		try {
			const bootstrap = await this.call("rms.api.pos.get_bootstrap");
			this.state.stores = bootstrap.stores || [];
			if (!this.state.stores.length) throw new Error(__("No assigned Store is available."));
			const select = this.page.main.find('[data-filter="store"]');
			select.html(`<option value="">${__("All assigned Stores")}</option>` + this.state.stores.map((row) => `<option value="${this.escape(row.name)}">${this.escape(row.title || row.name)}</option>`).join(""));
			await this.loadJobs();
		} catch (error) { this.renderError(error); }
	}

	watch() {
		clearTimeout(this.refreshTimer);
		this.refreshTimer = setTimeout(async () => {
			if (frappe.get_route()[0] !== "print-dispatch-queue") return;
			await this.loadJobs(true);
			this.watch();
		}, 5000);
	}

	async loadJobs(quiet = false) {
		const content = this.page.main.find('[data-role="content"]');
		if (!quiet) content.html(`<div class="rms-print-queue-state">${__("Loading print jobs…")}</div>`);
		try {
			this.state.jobs = await this.call("get_print_dispatch_jobs", { store: this.state.store || null, status: this.state.status || null }) || [];
			this.render();
		} catch (error) { this.renderError(error); }
	}

	render() {
		const jobs = this.state.jobs;
		this.page.main.find('[data-count="all"]').text(jobs.length);
		this.page.main.find('[data-count="active"]').text(jobs.filter((job) => ["Queued", "Printing"].includes(job.status)).length);
		this.page.main.find('[data-count="failed"]').text(jobs.filter((job) => ["Failed", "Check printer"].includes(job.status)).length);
		this.page.main.find('[data-count="submitted"]').text(jobs.filter((job) => ["Submitted", "Sent to printer"].includes(job.status)).length);
		if (!jobs.length) {
			this.page.main.find('[data-role="content"]').html(`<div class="rms-print-queue-state"><b>${__("No print jobs found")}</b><span>${__("Try another Store or status filter.")}</span></div>`);
			return;
		}
		const rows = jobs.map((job) => {
			const canRetry = ["Failed", "Cancelled"].includes(job.status);
			const submitted = ["Submitted", "Sent to printer"].includes(job.status);
			const status = this.escape(submitted ? __("Submitted · output unverified") :
				job.status === "Printed" && !job.format_version ? __("Printed (legacy)") : __(job.status));
			return `<tr><td><a href="/app/print-dispatch-job/${encodeURIComponent(job.name)}">${this.escape(job.name)}</a><small>${this.escape(job.document_type)} · ${this.escape(job.document_name)}</small></td>
				<td>${this.escape(job.store)}<small>${this.escape(job.preparation_area || "")}</small></td>
				<td>${this.escape(job.destination_printer || job.print_device)}<small>${this.escape([job.delivery_channel && __(job.delivery_channel), job.destination_printer && job.print_device].filter(Boolean).join(" · "))}</small></td><td><span class="rms-print-status is-${this.escape(job.status.toLowerCase().replaceAll(" ", "-"))}">${status}</span><small>${this.escape(job.delivery_phase || "")}</small></td>
				<td>${this.escape(job.attempt_count || 0)}</td><td>${job.last_error ? `<span class="rms-print-error" title="${this.escape(job.last_error)}">${this.escape(job.last_error)}</span>` : "—"}</td>
				<td>${this.escape(job.queued_at || "—")}${job.next_attempt_at ? `<small>${__("Next attempt")} · ${this.escape(job.next_attempt_at)}</small>` : ""}</td><td>${job.format_version ? `<button class="btn btn-default btn-xs" data-preview="${this.escape(job.name)}">${__("View slip")}</button>` : ""}${["Check printer", "Submitted", "Sent to printer", "Printed", "Print dialog requested"].includes(job.status) && job.format_version ? `<button class="btn btn-default btn-xs" data-copy="${this.escape(job.name)}">${__("Print copy")}</button>` : ""}${canRetry ? `<button class="btn btn-default btn-xs" data-retry-job="${this.escape(job.name)}">${__("Retry")}</button>` : "—"}</td></tr>`;
		}).join("");
		this.page.main.find('[data-role="content"]').html(`<table class="rms-print-queue-table"><thead><tr><th>${__("Job / Source")}</th><th>${__("Store / Area")}</th><th>${__("Printer / queue")}</th><th>${__("Status")}</th><th>${__("Attempts")}</th><th>${__("Last error")}</th><th>${__("Queued")}</th><th></th></tr></thead><tbody>${rows}</tbody></table>`);
	}

	async retry(name) {
		try {
			await this.call("retry_print_job", { print_job_name: name });
			frappe.show_alert({ message: __("Print job queued for retry"), indicator: "green" });
			await this.loadJobs();
		} catch (error) { this.renderError(error); }
	}

	renderError(error) {
		this.page.main.find('[data-role="content"]').html(`<div class="rms-print-queue-state is-error"><b>${__("Unable to load print jobs")}</b><span>${this.escape(error?.message || error)}</span></div>`);
	}
}
