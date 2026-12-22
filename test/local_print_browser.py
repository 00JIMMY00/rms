"""Run with Playwright and Chromium installed: python test/local_print_browser.py."""

from pathlib import Path

from playwright.sync_api import sync_playwright


SCRIPT = Path(__file__).resolve().parents[1] / "rms/public/js/local_print.js"
URL = "http://localhost/pos-test"
SCOPE = {"user": "Cashier", "store": "Store"}
SLIP = {"id": "receipt:123", "reference": "123", "store": "Store", "rows": [["heading", "Test", ""]]}
QZ = """
globalThis.sha256 = () => {};
globalThis.findCount = 0;
globalThis.submissions = 0;
let connected = false;
globalThis.qz = {
    websocket: {isActive: () => connected, connect: async () => { connected = true; }},
    api: {setSha256Type() {}},
    security: {setCertificatePromise() {}, setSignatureAlgorithm() {}, setSignaturePromise() {}},
    printers: {find: async name => {
        findCount++;
        if (name !== 'USB') throw Error('Unexpected QZ printer lookup');
        return globalThis.unplugged ? [] : name;
    }},
    configs: {create: name => ({name})},
    print: async (destination, [command]) => {
        if (destination.name !== 'USB' || !atob(command.data).endsWith('\x1dV\x00'))
            throw Error('Invalid print job');
        submissions++;
        if (globalThis.interrupted) throw Error('QZ lost the acknowledgment');
    },
};
"""


def test_local_queue():
	with sync_playwright() as playwright:
		browser = playwright.chromium.launch()
		context = browser.new_context()
		context.route(URL, lambda route: route.fulfill(body="<title>Test POS</title>", content_type="text/html"))
		context.add_init_script(QZ)
		first = context.new_page()
		first.goto(URL)
		first.add_script_tag(path=SCRIPT)
		# A network-only register can check a new cart even with IndexedDB disabled.
		assert first.evaluate("""async scope => {
			const factory = indexedDB;
			Object.defineProperty(window, 'indexedDB', {configurable: true, value: undefined});
			try { return (await rmsLocalPrint.checkoutAttempt(scope, 'ca-fe')) == null; }
			finally { Object.defineProperty(window, 'indexedDB', {configurable: true, value: factory}); }
		}""", SCOPE)
		first.evaluate("""scope => new Promise((resolve, reject) => {
			const opening = indexedDB.open('rms-local-print', 1);
			opening.onupgradeneeded = () => {
				const db = opening.result;
				db.createObjectStore('settings').put({
					queue: 'USB', key: {}, certificate: 'test', from: 0, to: Date.now() + 600000,
				}, 'printer');
				const jobs = db.createObjectStore('jobs', {keyPath: 'name', autoIncrement: true});
				jobs.createIndex('scope', ['user', 'store']);
				for (const phase of ['Preparing', 'Sending']) {
					jobs.add({...scope, printer: 'USB', status: 'Printing', phase, history: [],
						original: phase, slip: {id: phase}, reference: phase, queuedAt: '2026-01-01'});
				}
				jobs.add({...scope, store: 'Other', printer: 'USB', status: 'Failed', original: 'receipt:123',
					slip: {id: 'receipt:123'}, reference: '123', history: []});
				jobs.add({...scope, printer: 'USB', status: 'Sent to printer', original: 'checkout:old',
					slip: {id: 'checkout:old'}, reference: 'F4-CAFE', history: []});
			};
			opening.onerror = () => reject(opening.error);
			opening.onsuccess = () => { globalThis.legacyDB = opening.result; resolve(); };
		})""", SCOPE)
		assert first.evaluate("s => rmsLocalPrint.checkoutAttempt(s, 'ca-fe').then(j => j.original)", SCOPE) == "checkout:old"
		second = context.new_page()
		second.goto(URL)
		second.add_script_tag(path=SCRIPT)
		blocked = "() => rmsLocalPrint.settings().then(() => '', error => error.message)"
		assert "Close other POS tabs" in first.evaluate(blocked)
		assert "Close other POS tabs" in second.evaluate(blocked)  # Queued behind the first blocked opener.
		first.evaluate("() => legacyDB.close()")
		assert second.evaluate("() => rmsLocalPrint.settings().then(config => config.queue)") == "USB"
		assert second.evaluate("s => rmsLocalPrint.checkoutAttempt(s, 'ca-fe').then(j => j.name)", SCOPE) == 4

		first.evaluate("scope => rmsLocalPrint.resume(scope)", SCOPE)
		assert first.evaluate("s => rmsLocalPrint.latest(s, 'Sending').then(j => j.status)", SCOPE) == "Check printer"
		assert first.evaluate("s => rmsLocalPrint.latest(s, 'Preparing').then(j => j.status)", SCOPE) == "Failed"
		assert first.evaluate("submissions") == 0

		for page in (first, second):
			page.evaluate("""([scope, slip]) => {
				globalThis.printJob = (...args) => rmsLocalPrint.print(scope, slip, ...args);
				const previous = IDBIndex.prototype.getAll;
				IDBIndex.prototype.getAll = function(...args) {
					if (this.name === 'scope') throw Error('Read entire print history during dispatch');
					return previous.apply(this, args);
				};
			}""", [SCOPE, SLIP])
		first.evaluate("() => { globalThis.original = printJob(); }")
		second.evaluate("() => { globalThis.original = printJob(); }")
		for page in (first, second):
			assert page.evaluate("original.then(j => j.status)") == "Sent to printer"
		assert first.evaluate("submissions") + second.evaluate("submissions") == 1
		job_id = first.evaluate("original.then(j => j.name)")

		first.evaluate("() => { globalThis.unplugged = true; }")
		failed = first.evaluate("id => printJob('copy', id)", job_id)
		assert failed["status"] == "Failed" and failed["copyOf"] == job_id
		first.evaluate("() => rmsLocalPrint.binding('Other printer', 512)")
		assert first.evaluate("id => printJob('retry', id).then(() => false, () => true)", failed["name"])
		assert first.evaluate("s => rmsLocalPrint.latest(s, 'receipt:123').then(j => j.status)", SCOPE) == "Failed"
		first.evaluate("() => rmsLocalPrint.binding('USB', 512)")
		first.evaluate("() => { unplugged = false; globalThis.interrupted = true; }")
		unknown = first.evaluate("id => printJob('retry', id)", failed["name"])
		assert unknown["status"] == "Check printer" and unknown["attempts"] == 2
		first.evaluate("s => rmsLocalPrint.resume(s)", SCOPE)
		assert first.evaluate("submissions") + second.evaluate("submissions") == 2
		assert first.evaluate("s => rmsLocalPrint.latest(s, 'receipt:123').then(j => j.name)", SCOPE) == failed["name"]
		assert first.evaluate("s => rmsLocalPrint.history(s, 1).then(rows => rows.map(j => j.name))", SCOPE) == [failed["name"]]
		assert first.evaluate("() => printJob('retry', 3).then(() => false, () => true)")

		first.evaluate("() => { globalThis.interrupted = false; findCount = 0; }")
		await_warm = """s => Promise.all([rmsLocalPrint.warm(), rmsLocalPrint.warm(), rmsLocalPrint.test(s)])"""
		assert first.evaluate(await_warm, SCOPE)[2]["status"] == "Sent to printer"
		assert first.evaluate("findCount") == 1

		first.evaluate("""([scope, slip]) => {
			globalThis.checkout = token => rmsLocalPrint.print(scope, {
				...slip, id: 'checkout:' + token, reference: 'F4-CA11'
			}, 'checkout');
		}""", [SCOPE, SLIP])
		first.evaluate("() => { unplugged = true; }")
		assert first.evaluate("checkout('A').then(j => j.status)") == "Failed"
		assert first.evaluate("scope => rmsLocalPrint.checkoutAttempt(scope, 'ca-11')", SCOPE) is None
		first.evaluate("() => { unplugged = false; }")
		assert first.evaluate("checkout('A').then(j => j.status)") == "Sent to printer"
		assert first.evaluate("s => rmsLocalPrint.checkoutAttempt(s, 'ca-11').then(j => j.original)", SCOPE) == "checkout:A"
		before = first.evaluate("submissions")
		assert first.evaluate("checkout('A').then(j => j.attempts)") == 2
		assert first.evaluate("checkout('B').then(() => false, () => true)")
		assert first.evaluate("submissions") == before
		# A transient failure while building the cart must not block a recovered printer.
		first.evaluate("async () => { unplugged = true; await rmsLocalPrint.warm(); unplugged = false; }")
		assert first.evaluate("s => rmsLocalPrint.test(s).then(j => j.status)", SCOPE) == "Sent to printer"
		browser.close()


if __name__ == "__main__":
	test_local_queue()
	print("Passed USB queue migration, cross-tab deduplication, recovery, retries, and warm-up.")
