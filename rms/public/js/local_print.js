/* The USB queue, signing identity, and renderer live in this browser profile. */
(() => {
	"use strict";
	if (window.rmsLocalPrint) return;
	const rsa = {name: "RSASSA-PKCS1-v1_5", hash: "SHA-512"};
	const encoder = new TextEncoder();
	const decode = encoded => Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
	const encode = data => {
		let text = "";
		for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
		return btoa(text);
	};
	const width = () => localStorage.getItem("rms:local-print-width") === "576" ? 576 : 512;
	const enabled = () => document.getElementById("app")?.dataset.registerPrinter !== "1" && localStorage.getItem("rms:local-print") === "1";
	const dbName = "rms-local-print";
	let database;
	function openDatabase(upgrade) {
		return new Promise((resolve, reject) => {
			const request = upgrade ? indexedDB.open(dbName, 2) : indexedDB.open(dbName);
			let expired = false;
			let missing = false;
			const blocked = () => {
				expired = true;
				clearTimeout(timer);
				reject(new Error("Close other POS tabs and reload to update the local print queue."));
			};
			// An opener queued behind another tab's blocked upgrade gets no blocked event.
			const timer = setTimeout(blocked, 5000);
			request.onblocked = blocked;
			request.onupgradeneeded = event => {
				if (!upgrade) {
					missing = true;
					request.transaction.abort();
					return;
				}
				if (!event.oldVersion) {
					request.result.createObjectStore("settings");
					request.result.createObjectStore("jobs", {keyPath: "name", autoIncrement: true})
						.createIndex("scope", ["user", "store"]);
				} else {
					// Early v1 bindings predate the local width hint.
					const printer = request.transaction.objectStore("settings").get("printer");
					printer.onsuccess = () => {
						if (printer.result?.queue) localStorage.setItem("rms:local-print-width", String(printer.result.width || 512));
					};
				}
				const jobs = request.transaction.objectStore("jobs");
				jobs.createIndex("slip", ["user", "store", "slip.id"]);
				jobs.createIndex("reference", ["user", "store", "reference"]);
				jobs.createIndex("status", ["user", "store", "printer", "status"]);
			};
			request.onsuccess = () => {
				clearTimeout(timer);
				if (expired) request.result.close();
				else resolve(request.result);
			};
			request.onerror = () => {
				clearTimeout(timer);
				if (missing) resolve();
				else reject(request.error);
			};
		});
	}
	function transaction(db, name, mode, operation) {
		return new Promise((resolve, reject) => {
			const tx = db.transaction(name, mode, mode === "readwrite" ? {durability: "strict"} : undefined);
			const request = operation(tx.objectStore(name));
			tx.oncomplete = () => resolve(request.result);
			tx.onabort = () => reject(tx.error || new Error("Local print storage could not be updated."));
		});
	}
	function store(name, mode, operation) {
		database ||= openDatabase(true).then(db => {
			db.onversionchange = () => { db.close(); database = undefined; };
			return db;
		}).catch(error => { database = undefined; throw error; });
		return database.then(db => transaction(db, name, mode, operation));
	}
	const read = () => store("settings", "readonly", table => table.get("printer"));
	const save = config => store("settings", "readwrite", table => table.put(config, "printer"));
	const jobsBy = (index, scope, ...values) => store("jobs", "readonly", table =>
		table.index(index).getAll([scope.user, scope.store, ...values]));
	const jobByName = name => store("jobs", "readonly", table => table.get(name));
	const slipJob = (scope, id, direction) => store("jobs", "readonly", table =>
		table.index("slip").openCursor([scope.user, scope.store, id], direction)).then(cursor => cursor?.value);
	const write = job => store("jobs", "readwrite", table => table.put(job));
	const active = job => ["Queued", "Printing"].includes(job.status);
	const notify = () => window.dispatchEvent(new Event("rms-local-print"));
	const updates = window.BroadcastChannel && new BroadcastChannel("rms-local-print");
	if (updates) updates.onmessage = notify;
	const changed = () => { notify(); updates?.postMessage("changed"); };
	const scopeValid = scope => scope?.user && scope.user !== "Guest" && scope.store;

	function pem(text, label) {
		const match = new RegExp("-----BEGIN " + label + "-----([A-Za-z0-9+/=\\s]+)-----END " + label + "-----").exec(text);
		if (!match) throw new Error("Choose the matching QZ certificate and PKCS#8 private-key.pem.");
		return decode(match[1].replace(/\s/g, ""));
	}
	// Read just the validity and SubjectPublicKeyInfo fields of the X.509 leaf.
	function certificateInfo(bytes) {
		function element(at, limit = bytes.length) {
			const start = at;
			const tag = bytes[at++];
			let length = bytes[at++];
			if (length >= 128) {
				const count = length & 127;
				if (!count || count > 3 || at + count > limit) throw new Error("Invalid QZ certificate.");
				length = 0;
				for (let i = 0; i < count; i++) length = length * 256 + bytes[at++];
			}
			const end = at + length;
			if (!Number.isFinite(end) || end > limit || end <= start) throw new Error("Invalid QZ certificate.");
			return {tag, start, body: at, end};
		}
		function children(parent) {
			const list = [];
			for (let next = parent.body; next < parent.end;) {
				const child = element(next, parent.end);
				list.push(child); next = child.end;
			}
			return list;
		}
		const tbs = children(children(element(0))[0]);
		if (tbs[0].tag === 160) tbs.shift();
		const date = item => {
			const value = new TextDecoder().decode(bytes.subarray(item.body, item.end));
			const match = /^(\d{2}|\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/.exec(value);
			if (!match) throw new Error("Invalid QZ certificate date.");
			const [, year, month, day, hour, minute, second] = match.map(Number);
			return Date.UTC(match[1].length === 4 ? year : year + (year >= 50 ? 1900 : 2000), month - 1, day, hour, minute, second);
		};
		const [from, to] = children(tbs[3]).map(date);
		const {start, end} = tbs[5];
		return {from, to, publicKey: bytes.slice(start, end)};
	}
	function valid(config) {
		if (!config?.key) throw new Error("Set up this register’s QZ certificate and key in Devices & printing.");
		if (Date.now() > config.to) throw new Error("This register’s QZ certificate has expired.");
		if (Date.now() < config.from) throw new Error("This register’s QZ certificate is not yet valid. Check the computer’s clock.");
	}
	let connecting;
	let connectedCertificate;
	function deadline(operation, message) {
		let timer;
		const expiry = new Promise((_resolve, reject) => {
			timer = setTimeout(() => reject(new Error(message)), 60000);
		});
		return Promise.race([operation, expiry]).finally(() => clearTimeout(timer));
	}
	async function connect(config) {
		valid(config);
		if (!window.qz || !window.sha256) throw new Error("QZ browser assets are unavailable. Reload the POS while online.");
		while (connecting) await connecting;
		if (qz.websocket.isActive() && connectedCertificate === config.certificate) return qz;
		connecting = (async () => {
			connectedCertificate = undefined;
			if (qz.websocket.isActive()) await qz.websocket.disconnect();
			qz.api.setSha256Type(window.sha256);
			qz.security.setCertificatePromise(async () => config.certificate, {rejectOnFailure: true});
			qz.security.setSignatureAlgorithm("SHA512");
			qz.security.setSignaturePromise(async digest => encode(new Uint8Array(
				await crypto.subtle.sign(rsa.name, config.key, encoder.encode(digest))
			)));
			try {
				await deadline(qz.websocket.connect({host: ["localhost", "localhost.qz.io"], usingSecure: true}),
					"QZ Tray did not respond. Check its approval prompt.");
				connectedCertificate = config.certificate;
			} catch (error) {
				throw new Error("Could not connect to QZ Tray. Start it on this computer and allow the selected certificate. " + error.message);
			}
		})().finally(() => { connecting = undefined; });
		await connecting;
		return qz;
	}
	async function importPair(certificateFile, keyFile) {
		const certificate = (await certificateFile.text()).trim();
		let info;
		try { info = certificateInfo(pem(certificate, "CERTIFICATE")); } catch (error) {
			throw new Error("Choose a valid QZ digital-certificate.txt. " + error.message);
		}
		const key = await crypto.subtle.importKey("pkcs8", pem(await keyFile.text(), "PRIVATE KEY"), rsa, false, ["sign"]);
		const publicKey = await crypto.subtle.importKey("spki", info.publicKey, rsa, false, ["verify"]);
		const challenge = crypto.getRandomValues(new Uint8Array(32));
		const signature = await crypto.subtle.sign(rsa.name, key, challenge);
		if (!await crypto.subtle.verify(rsa.name, publicKey, signature, challenge)) {
			throw new Error("These files do not match. Select the certificate and key generated together on this computer.");
		}
		const {queue, width} = await read() || {};
		const config = {certificate, key, queue, width, from: info.from, to: info.to};
		valid(config);
		await save(config);
		changed();
	}
	async function printers() {
		try {
			const socket = await connect(await read());
			return [].concat(await deadline(socket.printers.find(), "QZ did not return the local printer list.")).filter(Boolean);
		}
		catch (error) { throw new Error("QZ printer lookup failed. Check QZ Site Manager for this certificate. " + error.message); }
	}
	async function binding(queue, width) {
		const config = await read();
		valid(config);
		const dots = Number(width) === 576 ? 576 : 512;
		await save({...config, queue, width: dots});
		localStorage.setItem("rms:local-print-width", String(dots));
		changed();
	}

	function raster(rows, width, tail = 64) {
		const canvas = document.createElement("canvas");
		canvas.width = width;
		const ctx = canvas.getContext("2d", {willReadFrequently: true});
		const size = style => ({heading: 32, item: 27, total: 26, small: 20})[style] || 23;
		const font = style => `${["heading", "item", "total"].includes(style) ? "bold" : "normal"} ${size(style)}px Arial, sans-serif`;
		const laid = [];
		for (const [style, text, value] of rows) {
			ctx.font = font(style);
			const budget = width - 20 - (value ? Math.ceil(ctx.measureText(value).width) + 14 : 0);
			const separate = budget < width / 2;
			for (const [index, part] of wrap(ctx, text, separate ? width - 20 : budget).entries())
				laid.push([style, part, !index && !separate ? value : ""]);
			if (value && separate) for (const part of wrap(ctx, value, width - 20)) laid.push(["right", part, ""]);
		}
		canvas.height = laid.reduce((height, [style]) => height + size(style) + 10, tail);
		ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, width, canvas.height);
		ctx.fillStyle = "#000"; ctx.textBaseline = "top";
		let y = 5;
		for (const [style, text, value] of laid) {
			ctx.font = font(style);
			ctx.direction = /^[^\p{L}]*\p{Script=Arabic}/u.test(text) ? "rtl" : "ltr";
			ctx.textAlign = ["heading", "center"].includes(style) ? "center" : style === "right" ? "right" : "left";
			if (style === "rule") ctx.fillRect(10, y + 10, width - 20, 2);
			else ctx.fillText(text, ctx.textAlign === "center" ? width / 2 : ctx.textAlign === "right" ? width - 10 : 10, y);
			if (value) { ctx.textAlign = "right"; ctx.direction = "ltr"; ctx.fillText(value, width - 10, y); }
			y += size(style) + 10;
		}
		return canvas;
	}
	function wrap(ctx, text, max) {
		const lines = [];
		for (const paragraph of String(text || "").split("\n")) {
			let line = "";
			for (const word of paragraph.split(/\s+/)) {
				if (line && ctx.measureText(line + " " + word).width > max) { lines.push(line); line = ""; }
				if (ctx.measureText(word).width <= max) { line = line ? line + " " + word : word; continue; }
				for (const char of word) {
					if (line && ctx.measureText(line + char).width > max) { lines.push(line); line = ""; }
					line += char;
				}
			}
			lines.push(line);
		}
		return lines;
	}
	function commands(canvas) {
		const {width, height} = canvas;
		const pixels = canvas.getContext("2d").getImageData(0, 0, width, height).data;
		const out = new Uint8Array(2 + (width / 8) * height + Math.ceil(height / 128) * 8 + 6);
		out.set([27, 64]);
		let offset = 2;
		for (let y = 0; y < height; y += 128) {
			const rows = Math.min(128, height - y);
			out.set([29, 118, 48, 0, width / 8, 0, rows, 0], offset);
			offset += 8;
			for (let x = 0; x < rows * width; x++) {
				if (pixels[(y * width + x) * 4] < 160) out[offset + (x >> 3)] |= 128 >> (x & 7);
			}
			offset += rows * width / 8;
		}
		out.set([10, 10, 10, 29, 86, 0], offset);
		return encode(out);
	}

	let preparedConnection;
	async function prepareConnection(config) {
		const socket = await connect(config);
		const printers = await deadline(socket.printers.find(config.queue), "QZ did not confirm the selected local printer.");
		if (![].concat(printers).includes(config.queue)) throw new Error("The selected USB printer is missing from QZ Tray.");
		return socket;
	}
	function preflight(config) {
		const ready = preparedConnection;
		if (ready?.queue === config.queue && ready.certificate === config.certificate &&
			(!ready.finished || Date.now() - ready.finished < 10000)) return ready;
		const preparation = {queue: config.queue, certificate: config.certificate};
		preparation.socket = prepareConnection(config).finally(() => { preparation.finished = Date.now(); });
		// Warm-up can finish before dispatch has a chance to await it.
		preparation.socket.catch(() => {});
		preparedConnection = preparation;
		return preparation;
	}
	async function warm() {
		try {
			const config = await read();
			if (!config?.queue || !config.key) return;
			const ready = preflight(config);
			try { await ready.socket; }
			catch {
				// A failed speculative lookup must not poison the next checkout.
				if (preparedConnection === ready) preparedConnection = undefined;
			}
		} catch { /* Dispatch reports setup errors on the print job. */ }
	}
	async function printConnection(config) {
		const ready = preflight(config);
		preparedConnection = undefined;
		const socket = await ready.socket;
		if (socket.websocket.isActive() && connectedCertificate === config.certificate) return socket;
		return prepareConnection(config);
	}
	async function dispatch(job, config) {
		let sending = false;
		let sendingAt;
		job.attempts++;
		job.started = new Date().toISOString();
		job.status = "Printing";
		job.error = "";
		await write(job);
		changed();
		try {
			if (job.printer !== config.queue) throw new Error("Reselect the printer saved on this print job.");
			const socket = await printConnection(config);
			const destination = socket.configs.create(job.printer, {
				jobName: "POS " + job.reference, forceRaw: navigator.userAgent.includes("Macintosh"),
			});
			job.phase = "Sending";
			await write(job);
			sending = true;
			sendingAt = Date.now();
			await deadline(socket.print(destination, [{type: "raw", format: "command", flavor: "base64", data: job.data}]),
				"QZ did not confirm submission. Check the paper and local spooler.");
			job.status = "Sent to printer";
		} catch (error) {
			job.status = sending ? "Check printer" : "Failed";
			job.error = error.message || String(error);
		}
		job.finished = new Date().toISOString();
		console.info("RMS workstation print", {
			status: job.status,
			queueMs: Date.parse(job.started) - Date.parse(job.queuedAt),
			setupMs: (sendingAt ?? Date.parse(job.finished)) - Date.parse(job.started),
			submissionMs: sendingAt == null ? undefined : Date.parse(job.finished) - sendingAt,
		});
		job.history.push({at: job.finished, status: job.status, error: job.error});
		await write(job);
		changed();
		return job;
	}
	async function recover(scope, printer) {
		const interrupted = await jobsBy("status", scope, printer, "Printing");
		for (const orphan of interrupted) {
			orphan.status = orphan.phase === "Sending" ? "Check printer" : "Failed";
			orphan.error = "The browser closed during this print attempt.";
			orphan.finished = new Date().toISOString();
			orphan.history.push({at: orphan.finished, status: orphan.status, error: orphan.error});
			await write(orphan);
		}
		if (interrupted.length) changed();
	}
	async function drain(scope, config) {
		await recover(scope, config.queue);
		const pending = await jobsBy("status", scope, config.queue, "Queued");
		pending.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.name - b.name);
		for (const waiting of pending) await dispatch(waiting, config);
	}
	async function receiptImage(slip, width, copy) {
		if (slip.error) throw new Error(slip.error);
		const marker = [["heading", "نسخة / COPY", ""]];
		if (!slip.bitmap) {
			if (!slip.rows?.length) throw new Error("Open the receipt to load it before printing.");
			return raster(copy ? [...marker, ...slip.rows] : slip.rows, width);
		}
		const body = new Image();
		body.src = "data:image/png;base64," + slip.bitmap;
		await body.decode();
		// Pad narrower receipts and scale down wider receipts to fit the selected print head.
		const bodyWidth = Math.min(width, body.naturalWidth);
		const bodyHeight = Math.round(body.naturalHeight * bodyWidth / body.naturalWidth);
		const header = copy && raster(marker, width, 8);
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = bodyHeight + (header ? header.height : 0);
		const ctx = canvas.getContext("2d", {willReadFrequently: true});
		ctx.fillStyle = "#fff";
		ctx.fillRect(0, 0, width, canvas.height);
		if (header) ctx.drawImage(header, 0, 0);
		ctx.drawImage(body, (width - bodyWidth) / 2, header ? header.height : 0, bodyWidth, bodyHeight);
		return canvas;
	}
	async function print(scope, slip, action = "original", jobName) {
		if (!scopeValid(scope)) throw new Error("Choose your POS store before printing.");
		if (!navigator.locks) throw new Error("Use a current browser that supports the local print queue.");
		if (slip?.store && slip.store !== scope.store) throw new Error("This receipt belongs to another store.");
		const config = await read();
		if (!config?.queue) throw new Error("Select this computer’s USB printer in Devices & printing.");
		const current = await navigator.locks.request("rms-local-print-queue", async () => {
			const source = jobName == null ? undefined : await jobByName(jobName);
			if (source && (source.store !== scope.store || source.user !== scope.user)) {
				throw new Error("This print action is no longer available.");
			}
			const original = slip && await slipJob(scope, slip.id, "next");
			const now = new Date().toISOString();
			let retry = action === "retry" && source;
			if (action === "checkout") {
				const related = await jobsBy("reference", scope, slip.reference);
				if (related.some(job => job.original?.startsWith("checkout:") &&
					job.original !== slip.id && ["Queued", "Printing", "Sent to printer", "Check printer"].includes(job.status))) {
					throw new Error("This cart changed after a receipt was sent. Check the earlier slip before saving with F1.");
				}
				retry = original;
				action = "original";
			}
			if (retry?.status === "Failed") {
				if (retry.printer !== config.queue) throw new Error("Reselect the printer saved on this print job.");
				retry.status = "Queued";
				retry.phase = "";
				retry.queuedAt = now;
				await write(retry);
				return retry;
			}
			if (action === "copy" && source && !active(source)) slip = source.slip;
			else if (action === "original" && original) return original;
			else if (action !== "original") throw new Error("This print action is no longer available.");
			if (!slip) throw new Error("Open the receipt to load it before printing.");
			// QZ can verify the bound queue while this tab renders and persists the slip.
			preflight(config);
			const image = await receiptImage(slip, config.width || width(), action === "copy");
			const preview = action !== "copy" && slip.bitmap && slip.width === image.width
				? "data:image/png;base64," + slip.bitmap : image.toDataURL("image/png");
			const job = {...scope, slip, reference: slip.reference, printer: config.queue, created: now, queuedAt: now,
				status: "Queued", attempts: 0, history: [], original: action === "original" ? slip.id : "",
				copyOf: action === "copy" ? source.name : null, data: commands(image), preview};
			job.name = await write(job);
			return job;
		});
		changed();
		if (active(current)) {
			if (current.printer !== config.queue) throw new Error("Reselect the printer saved on this print job.");
			await navigator.locks.request("rms-local-print:" + config.queue, () => drain(scope, config));
		}
		return jobByName(current.name);
	}
	async function history(scope, limit = Infinity) {
		if (!scopeValid(scope)) return [];
		const config = await read();
		if (config?.queue && navigator.locks) {
			await navigator.locks.request("rms-local-print:" + config.queue, {ifAvailable: true}, async lock => {
				if (lock) await recover(scope, config.queue);
			});
		}
		return store("jobs", "readonly", table => {
			const rows = [];
			const request = table.index("scope").openCursor([scope.user, scope.store], "prev");
			request.onsuccess = () => {
				const cursor = request.result;
				if (!cursor || rows.length >= limit) return;
				rows.push(cursor.value);
				if (rows.length < limit) cursor.continue();
			};
			return {result: rows};
		});
	}
	async function latest(scope, id) {
		if (scopeValid(scope) && id) return slipJob(scope, id, "prev");
	}
	async function checkoutAttempt(scope, cartId) {
		if (!scopeValid(scope) || !cartId) return;
		let knownQueue = Boolean(localStorage.getItem("rms:local-print-width"));
		if (!knownQueue) {
			// Only legacy v1 bindings can have printed a checkout without the width hint.
			try {
				if (!window.indexedDB) return;
				if (indexedDB.databases) {
					const existing = await indexedDB.databases();
					knownQueue = existing.some(db => db.name === dbName && db.version === 1);
					if (!knownQueue) return;
				}
			} catch { return; }
		}
		const reference = "F4-" + cartId.replaceAll("-", "").toUpperCase();
		const cached = database;
		// Checking a changed route must also work while another register tab is using v1.
		const db = await (cached || openDatabase(false)).catch(error => {
			if (knownQueue || !["SecurityError", "InvalidStateError", "UnknownError"].includes(error.name)) throw error;
		});
		if (!db) return;
		try {
			return await transaction(db, "jobs", "readonly", table => {
				const indexed = table.indexNames.contains("reference");
				const key = [scope.user, scope.store];
				if (indexed) key.push(reference);
				const request = table.index(indexed ? "reference" : "scope").openCursor(key, "prev");
				const found = {};
				request.onsuccess = () => {
					const cursor = request.result;
					if (!cursor) return;
					const job = cursor.value;
					if (job.reference === reference && job.original?.startsWith("checkout:") &&
						(active(job) || job.status === "Sent to printer" || job.status === "Check printer")) {
						found.result = {name: job.name, original: job.original, status: job.status, error: job.error};
					} else cursor.continue();
				};
				return found;
			});
		} finally {
			if (!cached) db.close();
		}
	}
	async function resume(scope) {
		if (!scopeValid(scope) || !navigator.locks) return;
		const config = await read();
		if (!config?.queue) return;
		await navigator.locks.request("rms-local-print:" + config.queue, () => drain(scope, config));
	}
	window.rmsLocalPrint = {
		enabled, width, setEnabled(value) { localStorage.setItem("rms:local-print", value ? "1" : "0"); changed(); },
		async settings() { const config = await read(); return {paired: !!config?.key, queue: config?.queue, width: config?.width}; },
		importPair, printers, binding, print, history, latest, checkoutAttempt, resume, warm,
		test(scope) { return print(scope, {id: crypto.randomUUID(), reference: "Printer test", rows: [
			["heading", "اختبار الطابعة / Printer test", ""], ["center", scope.store, ""],
			["small", new Date().toLocaleString(), ""],
		]}); },
	};
})();
