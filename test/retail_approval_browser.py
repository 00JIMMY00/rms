"""Exercise manager selection, approval methods and scanner isolation in the built POS."""

from playwright.sync_api import expect, sync_playwright

from retail_fast_checkout_browser import Register


class ApprovalRegister(Register):
	def rpc(self, method, args):
		if method == "rms.api.retail_invoice.review_discount":
			proof = args.get("approval")
			if not proof:
				return dict(
					requires_manager_authorization=True,
					amount=1,
					currency="EGP",
					operation_hash="reviewed",
					approvers=[
						dict(
							user="Manager", full_name="Store Manager", methods=["Barcode", "Password", "OTP"]
						)
					],
				)
			assert proof["approver"] == "Manager" and proof["operation_hash"] == "reviewed"
			if proof.get("send"):
				return dict(delivered_to="Manager", resend_after_seconds=60)
			assert (
				proof["pwd"]
				== {"Barcode": "202", "Password": "manager-password", "OTP": "123456"}[proof["method"]]
			)
			return dict(approval="Approved")
		return super().rpc(method, args)


def test_retail_approval():
	with sync_playwright() as playwright:
		browser = playwright.chromium.launch()
		for method in ("Barcode", "Password", "OTP"):
			register = ApprovalRegister(browser)
			page = register.page
			page.get_by_role("button", name="Add Coffee").click()
			page.get_by_title("Invoice discount", exact=True).click()
			page.get_by_label("Discount value", exact=True).fill("10")
			page.get_by_label("Reason", exact=True).fill("Staff discount")
			page.get_by_role("button", name="Apply discount", exact=True).click()
			dialog = page.get_by_role("dialog", name="Authorize discount")
			person = dialog.get_by_role("button", name="Store Manager Manager")
			expect(dialog.get_by_role("heading", name="Choose an authorizer")).to_be_visible()
			person.click()
			dialog.get_by_role("button", name="Change", exact=True).click()
			expect(person).to_be_focused()
			person.click()
			dialog.get_by_role("button", name={"Barcode": "Access card", "Password": "Password", "OTP": "OTP"}[method], exact=True).click()
			if method == "OTP":
				dialog.get_by_role("button", name="Send code", exact=True).click()
				expect(dialog.get_by_role("button", name="Resend code", exact=False)).to_be_disabled()
				dialog.get_by_role("button", name="Password", exact=True).click()
				dialog.get_by_role("button", name="OTP", exact=True).click()
				expect(dialog.get_by_role("button", name="Resend code", exact=False)).to_be_disabled()
				dialog.get_by_label("Six-digit code", exact=True).fill("١٢٣٤٥٦")
			elif method == "Barcode":
				expect(dialog.get_by_label("Scan approval card", exact=True)).to_be_focused()
				page.keyboard.type("202")
			else:
				dialog.get_by_label("Approval password", exact=True).fill("manager-password")
			page.keyboard.press("Enter")
			expect(dialog).to_have_count(0)
			expect(page.get_by_text("Discount applied", exact=True)).to_be_visible()
			expect(register.cart.get_by_text("Coffee", exact=True)).to_be_visible()
			expect(register.cart.get_by_text("Tea", exact=True)).to_have_count(0)
			register.close()
		browser.close()


if __name__ == "__main__":
	test_retail_approval()
