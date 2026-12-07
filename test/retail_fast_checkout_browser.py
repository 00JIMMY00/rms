"""Build the retail bundle, then run with Playwright and Chromium installed."""

import json
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


ASSETS = Path(__file__).resolve().parents[1] / "rms/public/retail-pos"
ASSET_URL = "/assets/rms/retail-pos/"
POS_URL = "http://localhost/retail-pos"
PREPARE = "rms.api.retail_invoice.prepare_checkout_receipt"
PAYMENT = {"mode_of_payment": "Cash", "default": 1}
PRODUCTS = {
	name: {"name": name, "title": title, "price": 5, "uom": "Each", "modifier_groups": [],
		"product_category": "Retail", "must_be_whole_number": True, "barcodes": [name]}
	for name, title in [("101", "Coffee"), ("202", "Tea"), ("303", "Juice")]
}


class Register:
	def __init__(self, browser, printer="network"):
		self.printer = printer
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
			return {"store": {"name": "Store", "title": "Store"}, "currency": "EGP",
				"brands": [{"name": "Retail", "pos_rounding_method": "Nearest"}],
				"order_types": [{"name": "Retail"}],
				"session": {"name": "Shift", "status": "Open", "payments": [PAYMENT]},
				"permissions": {"can_checkout": True, "can_reprint_receipts": True}}
		if method == "rms.api.pos.get_pos_context":
			return {"customer": "Walk-in", "currency": "EGP", "payments": [PAYMENT],
				"workstation_usb": self.printer == "usb",
				"receipt_printer": {"name": "Browser", "channel": "Browser print dialog"}
				if self.printer == "configured-browser" else None}
		if method == "rms.api.retail_register.catalog":
			return list(PRODUCTS.values()) if not args.get("search") else []
		if method == "rms.api.retail_inventory.scan":
			return {"config": PRODUCTS[args["code"]], "qty": 1}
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
		verify_print_paths(browser)


if __name__ == "__main__":
	test_fast_checkout()
	print("Passed immediate cart entry, queued sales, recovery, and USB and browser print flows.")
