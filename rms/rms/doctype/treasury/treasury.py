import frappe
from frappe import _
from frappe.model.document import Document

from rms import treasury as ledger


class Treasury(Document):
	def validate(self):
		from arab_streaming.streaming.context import replay_source

		if replay_source():
			# The Master validated this record. Local shifts must not reject its copy.
			return
		self.company = frappe.db.get_value("Store", self.store, "company")
		self.validate_identity()
		self.validate_main_safe()
		self.set_accounts()
		self.validate_accounts()

	def on_trash(self):
		if self.is_used():
			frappe.throw(_("This treasury has shifts or ledger entries. Disable it instead."))

	def is_used(self):
		return bool(
			frappe.db.exists("Cashier Session", {"treasury": self.name})
			or (self.cash_account and frappe.db.exists("GL Entry", {"account": self.cash_account}))
		)

	def validate_identity(self):
		previous = self.get_doc_before_save()
		if not previous:
			return
		changed = [f for f in ("store", "treasury_type", "cash_account") if self.get(f) != previous.get(f)]
		if changed and previous.is_used():
			frappe.throw(_("The store, type and cash account cannot change after the treasury has been used."))
		if previous.enabled and not self.enabled:
			if frappe.db.exists("Cashier Session", {"treasury": self.name, "status": ["in", ["Open", "Closing"]]}):
				frappe.throw(_("Close the open shift on this drawer before disabling it."))
			device = frappe.db.get_value("Store POS Device", {"treasury": self.name, "enabled": 1}, "parent")
			drawer = frappe.db.get_value("Treasury", {"main_safe": self.name, "enabled": 1}, "title")
			if device or drawer:
				frappe.throw(_("This treasury is still used by {0}.").format(device or drawer))

	def validate_main_safe(self):
		if self.treasury_type == ledger.SAFE:
			self.main_safe = self.difference_account = None
			self.set("accounts", [])
			return
		safe = frappe.db.get_value(
			"Treasury", self.main_safe, ["store", "treasury_type", "enabled"], as_dict=True
		) if self.main_safe else None
		if not safe or safe.store != self.store or safe.treasury_type != ledger.SAFE or not safe.enabled:
			frappe.throw(_("Choose an enabled Main Safe from the same Store."))

	def set_accounts(self):
		if not self.cash_account:
			self.cash_account = ledger.create_cash_account(self.company, self.title)
		if self.treasury_type == ledger.DRAWER and not self.difference_account:
			self.difference_account = ledger.ensure_difference_account(self.company)

	def validate_accounts(self):
		self.check_account(self.cash_account)
		other = frappe.db.get_value(
			"Treasury", {"cash_account": self.cash_account, "name": ["!=", self.name]}, "title"
		)
		if other:
			frappe.throw(_("Cash account {0} already belongs to treasury {1}.").format(self.cash_account, other))
		if self.difference_account:
			self.check_account(self.difference_account, root_types=("Expense", "Income"))
		seen = set()
		for row in self.accounts:
			if row.mode_of_payment in seen:
				frappe.throw(_("Row {0}: this payment method is already listed.").format(row.idx))
			seen.add(row.mode_of_payment)
			if ledger.is_cash(row.mode_of_payment):
				frappe.throw(_("Row {0}: cash always uses the treasury's cash account.").format(row.idx))
			self.check_account(row.account)

	def check_account(self, name, root_types=("Asset",)):
		info = frappe.db.get_value(
			"Account", name, ["company", "root_type", "account_type", "is_group", "disabled", "account_currency"],
			as_dict=True,
		)
		currency = frappe.get_cached_value("Company", self.company, "default_currency")
		if (
			not info
			or info.company != self.company
			or info.is_group
			or info.disabled
			or info.root_type not in root_types
			or info.account_currency != currency
			or (root_types == ("Asset",) and info.account_type not in ("Cash", "Bank"))
		):
			frappe.throw(
				_("Account {0} must be an active ledger of the right type in the Store's Company and currency.").format(name)
			)
