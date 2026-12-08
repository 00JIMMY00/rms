"""Build the retail bundle, then run with Playwright and Chromium installed."""

import json
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


ASSETS = Path(__file__).resolve().parents[1] / "rms/public/retail-pos"
ASSET_URL = "/assets/rms/retail-pos/"
POS_URL = "http://localhost/retail-pos"
PREPARE = "rms.api.retail_invoice.prepare_checkout_receipt"
SCAN_CATALOG = "rms.api.retail_register.scan_catalog"
PAYMENT = {"mode_of_payment": "Cash", "default": 1}
PRODUCTS = {
	name: {"name": name, "title": title, "price": 5, "uom": "Each", "modifier_groups": [],
		"product_category": "Retail", "must_be_whole_number": True, "barcodes": [name]}
	for name, title in [("101", "Coffee"), ("202", "Tea"), ("303", "Juice")]
}


class Register:
	def __init__(self, browser, printer="network", auto_receipt=False):
		self.printer = printer
		self.auto_receipt = auto_receipt
		self.methods = [PAYMENT, {"mode_of_payment": "Card", "type": "Bank"}]
		self.prepared = []
		self.saved = []
		self.status = {}
		self.pause_prepare = False
		self.preparing = None
		self.context = browser.new_context(viewport={"width": 1440, "height": 900})
		self.context.route("**/*", self.route)
		self.page = self.context.new_page()
		self.page.add_init_script("""window.rmsLocalPrint = {
			enabled: () => false, width: () => 512, warm: async () => {}, resume: async () => {},
			checkoutAttempt: async () => undefined,
			print: (_, slip) => new Promise(resolve => {
				window.finishPrint = () => resolve({name: slip.id, status: 'Sent to printer'});
			}),
		};
		const frameWindow = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
		Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {...frameWindow, get() {
			const frame = frameWindow.get.call(this);
			if (this.classList.contains('retail-print-frame')) {
				frame.print = () => frame.dispatchEvent(new frame.Event('afterprint'));
			}
			return frame;
		}});""")
		self.page.goto(POS_URL)
		self.search = self.page.get_by_role("combobox", name="Search products or barcode")
		self.cart = self.page.locator(".sale-panel")

	def route(self, route):
		path = urlparse(route.request.url).path
		if path == "/retail-pos":
			main = json.loads((ASSETS / "manifest.json").read_text())["src/main.tsx"]
			styles = "".join(f'<link rel="stylesheet" href="{ASSET_URL}{css}">' for css in main["css"])
			route.fulfill(content_type="text/html", body=f'''<!doctype html><html lang="en"><head>{styles}</head>
				<body><div id="app" data-user="Cashier" data-locked="0"></div>
				<script type="module" src="{ASSET_URL}{main['file']}"></script></body></html>''')
		elif path.startswith(ASSET_URL):
			route.fulfill(path=ASSETS / path.removeprefix(ASSET_URL))
		elif path.startswith("/api/method/"):
			method = path.removeprefix("/api/method/")
			args = route.request.post_data_json
			if method == PREPARE and self.pause_prepare:
				self.preparing = route
				return
			route.fulfill(json={"message": self.rpc(method, args)})
		else:
			route.fulfill(status=404)

	def rpc(self, method, args):
		if method == "rms.api.pos.get_bootstrap":
			return {"store": {"name": "Store", "title": "Store"}, "stores": [{"name": "Store", "title": "Store"}], "currency": "EGP",
				"brands": [{"name": "Retail", "pos_rounding_method": "Nearest"}],
				"order_types": [{"name": "Retail"}],
				"session": {"name": "Shift", "status": "Open", "payments": self.methods},
				"permissions": {"can_checkout": True, "can_reprint_receipts": True}}
		if method == "rms.api.pos.get_pos_context":
			return {"customer": "Walk-in", "currency": "EGP", "payments": self.methods, "auto_receipt": self.auto_receipt,
				"workstation_usb": self.printer == "usb",
				"receipt_printer": {"name": "Browser", "channel": "Browser print dialog"}
				if self.printer == "configured-browser" else None}
		if method == "rms.api.retail_register.catalog":
			return list(PRODUCTS.values()) if not args.get("search") else []
		if method == SCAN_CATALOG:
			unit = {"price": 5, "factor": 1, "whole": True, "batch_rates": {}}
			rows = [dict(p, item_code="SKU-" + code, units={"Each": unit},
				barcode_units=[[code, "Each"]], batches=[], serials=[]) for code, p in PRODUCTS.items()]
			rows[0]["barcode_units"].append(["CASE101", "Box"])
			rows[0]["units"]["Box"] = dict(unit, factor=6, price=28)
			rows[1]["units"]["Each"] = dict(unit, whole=False)
			rows.append(dict(rows[2], name="Tracked", title="Tracked", item_code="TRACKED", barcode_units=[], has_serial=True, serials=[["SERIAL-7", None]]))
			rows.append(dict(rows[2], name="BatchItem", title="Batch item", item_code="BATCHED", barcode_units=[], has_batch=True,
				batches=[{"name": "LOT-A", "available": 10}], units={"Each": dict(unit, batch_rates={"LOT-A": 8})}))
			return {"products": rows, "scale": getattr(self, "scale", {"mask": "21IIIWWWWW", "decimals": 3}), "scan_tracking": True}
		if method == "rms.api.retail_invoice.quote":
			return self.quote(args["cart"])
		if method == PREPARE:
			cart = args["cart"]
			self.prepared.append(cart)
			key = cart["client_id"]
			if self.printer in ("network", "configured-browser"):
				self.status[key] = "Queued"
				return {"checkout": self.checkout_status(key)}
			quote = self.quote(cart)
			receipt = {"quote": quote, "due": quote["total"], "token": key}
			if self.printer == "usb":
				receipt["local_receipt"] = {"id": key, "store": "Store"}
			else:
				receipt["html"] = "<p>Receipt</p>"
			return receipt
		if method == "rms.checkout_queue.status":
			return self.checkout_status(args["name"])
		if method == "rms.api.retail_invoice.save":
			self.saved.append(args["cart"])
			return {"pos_invoice": "POS-1"}
		raise AssertionError(f"Unexpected method {method}")

	@staticmethod
	def quote(cart):
		total = sum(line["qty"] * line["price"] for line in cart["lines"])
		return {"total": total, "subtotal": total, "tax": 0, "discount": 0, "currency": "EGP",
			"base_currency": "EGP", "conversion_rate": 1, "quote_hash": str(total), "lines": []}

	def checkout_status(self, key):
		status = self.status[key]
		return {"name": key, "status": status, "pos_invoice": f"POS-{key[:6]}" if status == "Completed" else None,
			"error": "Temporary save failure" if status == "Failed" else None,
			"job": {"name": f"print-{key[:6]}", "status": "Submitted"}}

	def add_first_sale(self):
		self.page.get_by_role("button", name="Add Coffee").click()
		expect(self.cart.get_by_text("Coffee", exact=True)).to_be_visible()
		with self.page.expect_response(f"**/{PREPARE}"):
			self.page.keyboard.press("F4")
		expect(self.search).to_be_focused()
		expect(self.cart.get_by_text("Coffee", exact=True)).to_have_count(0)
		return self.prepared[-1]["client_id"]

	def release_prepare(self):
		self.pause_prepare = False
		route = self.preparing
		self.preparing = None
		route.fulfill(json={"message": self.rpc(PREPARE, route.request.post_data_json)})

	def scan(self, code):
		self.page.keyboard.type(code)
		self.page.keyboard.press("Enter")
		expect(self.cart.get_by_text(PRODUCTS[code]["title"], exact=True)).to_be_visible()

	def close(self):
		self.context.close()


def verify_network_sales_and_recovery(browser):
	register = Register(browser)
	page = register.page
	register.pause_prepare = True
	page.get_by_role("button", name="Add Coffee").click()
	register.cart.get_by_role("spinbutton", name="Quantity of Coffee").fill("2")
	with page.expect_request(f"**/{PREPARE}"):
		page.keyboard.press("F4")
	expect(register.search).to_be_focused()
	register.scan("202")
	assert not register.prepared
	register.release_prepare()
	first = register.prepared[-1]["client_id"]
	assert register.prepared[-1]["lines"][0]["qty"] == 2
	page.keyboard.press("F4")
	expect(register.search).to_be_focused()
	register.scan("303")
	assert len(register.prepared) == 1

	# A reload keeps the queued sales separate from the active third cart.
	with page.expect_response(f"**/{PREPARE}"):
		page.reload()
	assert register.prepared[-1]["client_id"] == first
	expect(register.cart.get_by_text("Juice", exact=True)).to_be_visible()
	with page.expect_response(f"**/{PREPARE}"):
		register.status[first] = "Failed"
	second = register.prepared[-1]
	assert second["client_id"] != first and second["lines"][0]["title"] == "Tea"
	expect(page.get_by_role("alert")).to_contain_text("Temporary save failure")
	expect(page.get_by_role("button", name="Review cart")).to_be_disabled()
	page.get_by_role("button", name="Dismiss warning").click()
	expect(page.get_by_role("alert").filter(has_text="Temporary save failure")).to_have_count(0)
	expect(register.cart.get_by_text("Juice", exact=True)).to_be_visible()
	page.get_by_role("button", name="Quick actions").click()
	page.get_by_text("Review pending sales", exact=True).click()
	expect(page.get_by_role("alert")).to_contain_text("Temporary save failure")

	with page.expect_response(f"**/{PREPARE}"):
		page.get_by_role("button", name="Retry sale").click()
		register.status[second["client_id"]] = "Completed"
	assert register.prepared[-1]["client_id"] == first
	page.keyboard.press("F2")
	page.keyboard.type("Tea")
	register.status[first] = "Completed"
	expect(page.get_by_text(f"Invoice saved · POS-{first[:6]}", exact=False)).to_be_visible()
	expect(register.cart.get_by_text("Juice", exact=True)).to_be_visible()
	expect(register.search).to_have_value("Tea")
	expect(register.search).to_be_focused()
	register.close()

	register = Register(browser)
	first = register.add_first_sale()
	register.status[first] = "Failed"
	register.page.get_by_role("button", name="Review cart").click()
	expect(register.cart.get_by_text("Coffee", exact=True)).to_be_visible()
	expect(register.search).to_be_focused()
	with register.page.expect_response("**/rms.api.retail_invoice.save"):
		register.page.keyboard.press("F1")
	assert register.saved[-1]["client_id"] == first
	expect(register.cart.get_by_text("Coffee", exact=True)).to_have_count(0)
	register.close()


def verify_rapid_scans_before_checkout(browser):
	register = Register(browser)
	page = register.page
	page.get_by_role("button", name="Add Juice").click()
	# Block the network after startup. Local lookup must handle successes and misses immediately.
	requests = []
	def offline(route):
		requests.append(route.request.url.rsplit("/", 1)[-1])
		route.abort()
	page.route("**/api/method/**", offline)
	page.keyboard.press("F2")
	for code in ("101", "202", "999", "101"):
		register.search.fill(code)
		register.search.press("Enter")
	expect(register.cart.get_by_role("spinbutton", name="Quantity of Coffee")).to_have_value("2")
	expect(register.cart.get_by_role("spinbutton", name="Quantity of Tea")).to_have_value("1")
	expect(page.get_by_role("alert").filter(has_text="999")).to_be_visible()
	assert set(requests) <= {"rms.api.retail_invoice.quote"}, requests
	page.unroute("**/api/method/**", offline)
	with page.expect_response(f"**/{PREPARE}"):
		page.keyboard.press("F4")
	assert [(line["title"], line["qty"]) for line in register.prepared[-1]["lines"]] == [
		("Juice", 1), ("Coffee", 2), ("Tea", 1)]
	register.close()


def verify_cached_scans(browser):
	register = Register(browser)
	page = register.page
	expect(page.get_by_role("button", name="Add Coffee")).to_be_visible()
	page.wait_for_function("""async () => {
		const db = await new Promise(resolve => {const r = indexedDB.open("rms-retail-scanner"); r.onsuccess = () => resolve(r.result)});
		try {return await new Promise(resolve => {
			const r = db.transaction("catalogs").objectStore("catalogs").count(); r.onsuccess = () => resolve(r.result > 0);
		});} finally {db.close()}
	}""")
	blocked = []
	page.route(f"**/{SCAN_CATALOG}", lambda route: blocked.append(route))
	page.reload()
	expect(page.get_by_role("button", name="Add Coffee")).to_be_visible()
	def scan(code):
		register.search.fill(code)
		register.search.press("Enter")
	for code in ("case101", "SKU-202", "2120201500", "SERIAL-7", "SERIAL-7", "LOT-A"):
		scan(code)
	expect(register.cart.get_by_role("spinbutton", name="Quantity of Tea")).to_have_value("2.5")
	expect(register.cart.get_by_role("spinbutton", name="Quantity of Tracked")).to_have_value("1")
	expect(page.get_by_role("alert").filter(has_text="Serial already in cart")).to_be_visible()
	assert len(blocked) == 1
	with page.expect_response(f"**/{PREPARE}"):
		page.keyboard.press("F4")
	lines = register.prepared[-1]["lines"]
	assert lines[0]["uom"] == "Box" and lines[0]["factor"] == 6 and lines[0]["price"] == 28
	assert lines[2]["serial"] == "SERIAL-7"
	assert lines[3]["batch"] == "LOT-A" and lines[3]["price"] == 8
	blocked[0].fulfill(json={"message": register.rpc(SCAN_CATALOG, {})})
	register.status[register.prepared[-1]["client_id"]] = "Completed"
	expect(page.get_by_text("Invoice saved · POS-", exact=False)).to_be_visible()
	register.close()


def verify_scanner_burst(browser):
	register = Register(browser)
	page = register.page
	expect(page.get_by_role("button", name="Add Tea")).to_be_visible()
	# Send real key events back-to-back, including unknown and malformed labels.
	register.scale = {"mask": "21IIIPPPPPX", "decimals": 2}
	with page.expect_response(f"**/{SCAN_CATALOG}"):
		page.reload()
	register.search.focus()
	for _ in range(20):
		page.keyboard.type("101")
		page.keyboard.press("Enter")
	for code in ("21202002500", "21202002501"):
		register.search.fill(code)
		register.search.press("Enter")
	expect(register.cart.get_by_role("spinbutton", name="Quantity of Coffee")).to_have_value("20")
	expect(register.cart.get_by_role("spinbutton", name="Quantity of Tea")).to_have_value("0.5")
	expect(page.get_by_role("alert").filter(has_text="check digit")).to_be_visible()
	register.close()


def verify_saved_invoice_conflict(browser):
	register = Register(browser, auto_receipt=True)
	page = register.page
	attempts = []

	def already_saved(route):
		route.fulfill(status=417, json={
			"exc_type": "ValidationError", "rms_existing_invoice": "POS-ORIGINAL",
			"message": "This sale was already saved as Cash on POS-ORIGINAL.",
		})

	def retry_after_lost_reply(route):
		args = route.request.post_data_json
		attempts.append((args["cart"]["client_id"], args["payments"][0]["mode_of_payment"]))
		if len(attempts) == 1:
			route.abort()
		else:
			already_saved(route)

	page.route(f"**/{PREPARE}", retry_after_lost_reply)
	page.route("**/rms.api.retail_receipt.get_receipt", lambda route: route.fulfill(json={"message": {
		"invoice": "POS-ORIGINAL", "items": [], "payments": [{"mode_of_payment": "Cash", "amount": 10}],
		"store": "Store", "currency": "EGP", "subtotal": 10, "total": 10,
	}}))
	page.route("**/rms.api.thermal_print.receipt", lambda route: route.fulfill(json={"message": {}}))
	page.get_by_role("button", name="Add Coffee").click()
	page.keyboard.press("F9")
	checkout = page.get_by_role("dialog", name="Complete the sale")
	confirm = checkout.get_by_role("button", name="Confirm payment", exact=False)
	confirm.click()
	expect(checkout.get_by_role("alert")).to_be_visible()
	card = checkout.get_by_role("button", name="Card", exact=True)
	card.click()
	confirm.click()
	original = page.get_by_role("dialog", name="Invoice details")
	expect(original.get_by_role("alert")).to_contain_text("POS-ORIGINAL")
	assert attempts == [(attempts[0][0], "Cash"), (attempts[0][0], "Card")]
	expect(original.get_by_text("Cash", exact=True)).to_be_visible()
	original.get_by_role("button", name="Done").click()
	expect(card).to_have_attribute("aria-pressed", "true")
	expect(checkout.get_by_role("alert")).to_contain_text("POS-ORIGINAL")
	checkout.get_by_role("button", name="View saved invoice").click()
	original.get_by_role("button", name="Done").click()
	checkout.get_by_role("button", name="Close / إغلاق").click()
	expect(register.cart.get_by_role("spinbutton", name="Quantity of Coffee")).to_have_value("1")
	register.close()

	# A conflict from a background F4 sale must leave the next customer's cart available.
	register = Register(browser)
	page = register.page
	register.pause_prepare = True
	page.get_by_role("button", name="Add Coffee").click()
	with page.expect_request(f"**/{PREPARE}"):
		page.keyboard.press("F4")
	register.scan("202")
	already_saved(register.preparing)
	expect(page.get_by_role("button", name="View saved invoice")).to_be_visible()
	warning = page.locator(".retail-alert").filter(has_text="POS-ORIGINAL")
	expect(warning.get_by_role("alert")).to_have_text("Invoice POS-ORIGINAL is already saved. This checkout was stopped.")
	expect(warning.get_by_role("button", name="Review cart")).to_have_count(0)
	expect(warning.get_by_role("button", name="Retry sale")).to_have_count(0)
	expect(page.get_by_role("dialog")).to_have_count(0)
	warning.get_by_role("button", name="Dismiss warning").press("Enter")
	expect(warning).to_have_count(0)
	expect(register.search).to_be_focused()
	register.scan("202")
	expect(register.cart.get_by_role("spinbutton", name="Quantity of Tea")).to_have_value("2")
	page.reload()
	expect(register.cart.get_by_role("spinbutton", name="Quantity of Tea")).to_have_value("2")
	expect(warning).to_have_count(0)
	assert not register.saved
	register.close()


def verify_shift_reconciliation(browser):
	class ShiftRegister(Register):
		def __init__(self, browser):
			self.outstanding = [{"name": "checkout-a", "reference_docname": "PRINT-A", "modified": "v1",
				"status": "Queued", "customer": "Walk-in", "total": 5, "currency": "EGP"}]
			self.retried = []
			self.closed = []
			super().__init__(browser)

		def rpc(self, method, args):
			if method == "rms.api.retail_register.balances":
				assert args["include_checkouts"] == 1
				return {"balances": [{"method": "Cash", "opening": 0, "expected": 5}], "checkouts": self.outstanding}
			if method == "rms.api.retail_register.retry_failed_checkout":
				self.retried.append(args)
				self.outstanding[0].update(status="Queued", modified="v3")
				return None
			if method == "rms.api.pos.close_session":
				self.closed.append(args)
				return {"status": "Closed"}
			return super().rpc(method, args)

	register = ShiftRegister(browser)
	page = register.page
	page.get_by_role("button", name="Close shift", exact=True).click()
	close = page.get_by_role("button", name="Close and reconcile")
	expect(page.get_by_text("PRINT-A", exact=True)).to_be_visible()
	expect(close).to_be_disabled()
	count = page.get_by_placeholder("Counted amount")
	count.fill("5")
	register.outstanding[0].update(status="Failed", error="Original save failed", modified="v2")
	page.get_by_role("button", name="Refresh balances").click()
	expect(page.get_by_text("Original save failed", exact=False)).to_be_visible()
	expect(close).to_be_disabled()
	page.get_by_role("button", name="Retry invoice save").click()
	expect(page.get_by_text("Saving invoice…", exact=False)).to_be_visible()
	assert register.retried == [{"store": "Store", "name": "checkout-a", "modified": "v2"}]
	register.outstanding[0].update(status="Failed", error="Invalid quantity", modified="v4")
	page.get_by_role("button", name="Refresh balances").click()
	expect(page.get_by_text("Invalid quantity", exact=False)).to_be_visible()
	expect(count).to_have_value("5")
	page.get_by_role("checkbox", name="I collected no payment", exact=False).check()
	with page.expect_response("**/rms.api.pos.close_session"):
		close.click()
	assert register.closed == [{"session_name": "Shift", "actual_amounts": {"Cash": 5},
		"reviewed_checkouts": {"checkout-a": "v4"}}]
	assert not register.saved and not register.prepared
	register.close()


def verify_print_paths(browser):
	for printer in ("usb", "browser"):
		register = Register(browser, printer)
		page = register.page
		first = register.add_first_sale()
		if printer == "usb":
			page.wait_for_function("typeof window.finishPrint === 'function'")
		else:
			expect(page.get_by_role("button", name="Print receipt")).to_be_visible()
			expect(page.get_by_role("dialog")).to_have_count(0)
		register.scan("202")
		assert not register.saved
		if printer == "usb":
			page.evaluate("finishPrint()")
		else:
			page.get_by_role("button", name="Print receipt").click()
		expect(page.get_by_text("Invoice saved · POS-1", exact=False)).to_be_visible()
		assert register.saved[0]["client_id"] == first
		expect(register.cart.get_by_text("Tea", exact=True)).to_be_visible()
		register.close()

	# A configured browser printer must not launch its queued job on top of the next cart.
	register = Register(browser, "configured-browser")
	page = register.page
	page.get_by_role("button", name="Add Coffee").click()
	page.keyboard.press("F4")
	print_receipt = page.get_by_role("button", name="Print receipt")
	expect(print_receipt).to_be_visible()
	expect(register.search).to_be_focused()
	register.scan("202")
	assert not register.prepared
	with page.expect_response(f"**/{PREPARE}"):
		print_receipt.click()
	first = register.prepared[-1]["client_id"]
	register.status[first] = "Completed"
	expect(page.get_by_text(f"Invoice saved · POS-{first[:6]}", exact=False)).to_be_visible()
	expect(register.cart.get_by_text("Tea", exact=True)).to_be_visible()
	register.close()


def test_fast_checkout():
	with sync_playwright() as playwright:
		browser = playwright.chromium.launch()
		verify_network_sales_and_recovery(browser)
		verify_rapid_scans_before_checkout(browser)
		verify_cached_scans(browser)
		verify_scanner_burst(browser)
		verify_saved_invoice_conflict(browser)
		verify_shift_reconciliation(browser)
		verify_print_paths(browser)


if __name__ == "__main__":
	test_fast_checkout()
	print("Passed rapid scans, checkout conflicts, queued sales, recovery, and USB and browser print flows.")
