// One workstation identity per browser profile. The server serializes claims across tabs.
(() => {
	"use strict";
	if (window.rmsUSB) return;
	const isPOS = () => /^\/(retail-pos|app\/(point-of-sale|table-management|print-dispatch-queue))(\/|$)/.test(location.pathname);
	function identify() {
		if (/(?:^|; )rms_usb_workstation=[a-f0-9]{32}(?:;|$)/.test(document.cookie)) return;
		const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
		document.cookie = "rms_usb_workstation=" + token + "; Path=/; Max-Age=31536000; SameSite=Strict" +
			(location.protocol === "https:" ? "; Secure" : "");
	}
	identify();
	async function api(method, args = {}) {
		const response = await fetch("/api/method/rms.api.usb_print." + method, {
			method: "POST", credentials: "same-origin",
			headers: {"Content-Type": "application/json",
				"X-RMS-Operator": encodeURIComponent(document.getElementById("app")?.dataset.user || window.frappe?.session?.user || ""),
				"X-Frappe-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || window.frappe?.csrf_token || ""},
			body: JSON.stringify(args),
		});
		if (!response.ok) throw new Error("USB print server returned " + response.status);
		return (await response.json()).message;
	}
	async function deliver(job) {
		const update = (event, detail) => api("update", {name: job.name, attempt: job.attempt, event, detail});
		if (job.bitmap) {
			const frame = document.createElement("iframe");
			frame.title = job.name;
			frame.style.cssText = "position:fixed;width:1px;height:1px;border:0;bottom:0;right:0";
			try {
				document.body.appendChild(frame);
				const page = frame.contentDocument;
				page.title = job.name;
				page.body.style.margin = "0";
				const style = page.createElement("style");
				style.textContent = "@page { margin: 0 } img { display:block; max-width:100% }";
				page.head.appendChild(style);
				const slip = page.createElement("img");
				slip.style.width = job.width_mm + "mm";
				slip.src = "data:image/png;base64," + job.bitmap;
				page.body.appendChild(slip);
				await slip.decode();
				await update("sending", "Browser print dialog");
				frame.contentWindow.addEventListener("afterprint", () => frame.remove(), {once: true});
				frame.contentWindow.focus();
				frame.contentWindow.print();
			} catch (err) {
				frame.remove();
				await update("error", String(err.message || err));
				return;
			}
			await update("dialog");
			return;
		}
	}

	let running = false;
	let usingBrowserPrint = false;
	let timer;
	function wake(active = false) {
		if (active === true) usingBrowserPrint = true;
		if (running || !isPOS()) return;
		clearTimeout(timer);
		timer = setTimeout(drain, 25);
	}
	async function drain() {
		if (running || !isPOS()) return;
		running = true;
		try {
			for (let job; (job = await api("claim", {browser_print: document.hidden ? 0 : 1})); ) await deliver(job);
		} catch {
			// A lost submission reply is reconciled by the server. Never resubmit it here.
		} finally {
			running = false;
		}
	}
	window.rmsUSB = {wake};
	window.addEventListener("focus", () => { if (usingBrowserPrint) wake(); });
	setInterval(() => { if (usingBrowserPrint && !document.hidden) wake(); }, 15000);
	if (window.jQuery) window.jQuery(document).ajaxComplete((_event, response) => {
		if (response.responseJSON?.message?.workstation_usb) wake(true);
	});
})();
