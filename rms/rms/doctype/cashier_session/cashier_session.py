import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt, now_datetime

from rms import checkout_queue, registers, treasury
from rms.streaming_replica import upstream, validate as validate_replica

from rms.utils import get_business_date


class CashierSession(Document):
	def streaming_local_links(self):
		# The branch saves its draft for recovery before consolidation runs.
		return ("pos_closing_entry",) if self.status == "Closing" else ()

	def before_insert(self):
		if upstream(self):
			return
		self.user = self.user or frappe.session.user
		self.load_store_defaults()
		self.status = "Open"
		self.opened_at = now_datetime()
		self.business_date = get_business_date(self.store)
		self.load_payment_methods()
		self.assign_drawer()

	def assign_drawer(self):
		device = registers.opening_device(self.store)
		self.register_id = device.register_id if device else None
		self.treasury = device.treasury if device else None
		if self.treasury:
			treasury.lock_drawer(self.treasury)

	def validate(self):
		if upstream(self):
			validate_replica(self)
			return
		self.validate_context()
		self.validate_open_session()
		self.validate_payments()
		self.update_expected_amounts()
		self.validate_status_change()

	def load_store_defaults(self):
		if not self.store:
			frappe.throw(_("Select a Store before opening a cashier session."))
		store = frappe.get_doc("Store", self.store)
		if not store.enabled:
			frappe.throw(_("The selected Store is disabled."))
		if not self.pos_profile:
			from rms.api.pos import get_pos_profile_for_store

			self.pos_profile = get_pos_profile_for_store(self.store, self.user) or store.pos_profile
		if not self.pos_profile:
			frappe.throw(_("Set a POS Profile on the Store or assign one to this POS User."))

	def load_payment_methods(self):
		if self.payments:
			return
		profile = frappe.get_doc("POS Profile", self.pos_profile)
		for method in profile.payments:
			self.append(
				"payments",
				{
					"mode_of_payment": method.mode_of_payment,
					"opening_amount": 0,
					"expected_amount": 0,
				},
			)
		if not self.payments:
			frappe.throw(_("Add at least one payment method to the Store POS Profile."))

	def validate_context(self):
		previous = self.get_doc_before_save()
		if previous and any(
			self.get(field) != previous.get(field)
			for field in ("store", "user", "pos_profile", "pos_opening_entry", "treasury")
		):
			frappe.throw(_("The Store, cashier, POS Profile, drawer and POS Opening Entry cannot be changed on an existing Cashier Session."))
		store = frappe.db.get_value("Store", self.store, ["company", "pos_profile", "enabled"], as_dict=True)
		if not store or not store.enabled:
			frappe.throw(_("Choose an enabled Store."))
		from rms.api.pos import get_active_pos_user

		pos_user = get_active_pos_user(self.user)
		assigned_profile = frappe.db.get_value("POS User Store", {
			"parent": pos_user, "parenttype": "POS User", "store": self.store,
		}, "pos_profile") if pos_user else None
		# An open till retains its original profile when future assignments change.
		if not previous and assigned_profile and self.pos_profile != assigned_profile:
			frappe.throw(_("Use the Cashier POS Profile assigned to this POS User and Store."))
		if not previous and not assigned_profile and store.pos_profile and self.pos_profile != store.pos_profile:
			frappe.throw(_("Use the POS Profile assigned to this Store or assign a cashier-specific POS Profile."))
		profile = frappe.db.get_value("POS Profile", self.pos_profile, ["company", "disabled"], as_dict=True)
		if not profile or profile.disabled or profile.company != store.company:
			frappe.throw(_("POS Profile must be enabled and belong to the Store Company."))
		if not self.pos_opening_entry:
			frappe.throw(_("Create the standard ERPNext POS Opening Entry before opening a Cashier Session."))
		opening = frappe.db.get_value("POS Opening Entry", self.pos_opening_entry,
			["company", "pos_profile", "user", "status"], as_dict=True)
		if (not opening or opening.company != store.company or opening.pos_profile != self.pos_profile
				or opening.user != self.user or (self.status == "Open" and opening.status != "Open")
				or (self.status in ("Closing", "Closed") and opening.status not in ("Open", "Closed"))):
			frappe.throw(_("The linked ERPNext POS Opening Entry must match the Store, POS Profile, and cashier, and remain in a valid status."))
		if not frappe.db.get_value("User", self.user, "enabled"):
			frappe.throw(_("The selected cashier User is disabled."))

		if pos_user:
			if not frappe.db.exists("POS User Store", {
				"parent": pos_user, "parenttype": "POS User", "store": self.store,
			}):
				frappe.throw(_("This POS User is not assigned to the selected Store."))
		elif not previous:
			frappe.throw(_("An enabled POS User is required to open a cashier session."), frappe.PermissionError)


	def validate_open_session(self):
		if self.status not in ("Open", "Closing") or self.closed_at:
			return
		from rms.api.pos import get_user_session

		if get_user_session(local_only=True, user=self.user, exclude=self.name):
			frappe.throw(_("This cashier already has an open session. Close it before opening another."))

	def validate_payments(self):
		configured = {
			row.mode_of_payment
			for row in frappe.get_all(
				"POS Payment Method",
				filters={"parent": self.pos_profile, "parenttype": "POS Profile"},
				fields=["mode_of_payment"],
			)
		}
		seen = set()
		for row in self.payments:
			if row.mode_of_payment in seen:
				frappe.throw(_("Each Mode of Payment can only appear once in the session."))
			seen.add(row.mode_of_payment)
			if row.mode_of_payment not in configured:
				frappe.throw(_("Mode of Payment {0} is not configured on the POS Profile.").format(row.mode_of_payment))
			# Empty Currency values can round-trip from MariaDB as 0 before closing.
			if row.actual_amount is not None and flt(row.actual_amount) != 0 and self.status not in ("Closing", "Closed"):
				frappe.throw(_("Actual amounts can only be entered while closing the session."))
		if configured != seen:
			frappe.throw(_("The session must retain all payment methods from its POS Profile."))

	def update_expected_amounts(self):
		paid_orders = frappe.get_all(
			"POS Order", filters={"cashier_session": self.name, "status": "Paid"}, pluck="name"
		)
		from rms.api.retail_invoice import tenders
		paid_by_method = {}
		for row in tenders(self.name):
			paid_by_method[row.mode_of_payment] = paid_by_method.get(row.mode_of_payment, 0) + row.amount
		if paid_orders:
			for payment in frappe.get_all(
				"POS Order Payment",
				filters={"parent": ["in", paid_orders], "parenttype": "POS Order"},
				fields=["mode_of_payment", "amount"],
			):
				paid_by_method[payment.mode_of_payment] = (
					paid_by_method.get(payment.mode_of_payment, 0) + (payment.amount or 0)
				)
		from rms.api.retail_credit import shift_receipts
		for receipt in shift_receipts(self.name):
			paid_by_method[receipt.mode_of_payment] = paid_by_method.get(receipt.mode_of_payment, 0) + receipt.amount
		from rms.api.retail_invoice import shift_refund_payments
		refunds = shift_refund_payments(frappe.get_all("POS Return", filters={
			"cashier_session": self.name, "status":"Approved", "docstatus":["<",2]
		}, pluck="name"))

		for payment in refunds:
			paid_by_method[payment.mode_of_payment] = paid_by_method.get(payment.mode_of_payment, 0) - payment.amount

		for expense in frappe.get_all(
			"Shift Expense",
			filters={"cashier_session": self.name, "status": "Posted"},
			fields=["mode_of_payment", "amount"],
		):
			paid_by_method[expense.mode_of_payment] = (
				paid_by_method.get(expense.mode_of_payment, 0) - (expense.amount or 0)
			)

		if frappe.db.exists("DocType", "Reservation Payment"):
			for event in frappe.get_all("Reservation Payment", filters={"cashier_session": self.name, "kind": ["in", ["Receive", "Refund"]]}, fields=["kind", "mode_of_payment", "amount"]):
				paid_by_method[event.mode_of_payment] = paid_by_method.get(event.mode_of_payment, 0) + (1 if event.kind == "Receive" else -1) * flt(event.amount)
		for row in self.payments:
			row.expected_amount = (row.opening_amount or 0) + paid_by_method.get(row.mode_of_payment, 0)
			row.difference = (
				(row.actual_amount or 0) - row.expected_amount
				if self.status in ("Closing", "Closed") and row.actual_amount is not None else 0
			)

	def validate_no_open_orders(self):
		filters = {"cashier_session": self.name, "status": ["not in", ["Paid", "Cancelled"]]}
		if not frappe.db.exists("POS Order", filters):
			return
		# The retired retail register left order-only carts behind. Its creation
		# receipt identifies them even when the same till also serves a restaurant.
		blocking = frappe.db.sql("""
			select o.name from `tabPOS Order` o
			where o.cashier_session = %s and o.status not in ('Paid', 'Cancelled')
			and (not exists (
				select 1 from `tabIntegration Request` r where r.reference_doctype = 'POS Order'
				and r.reference_docname = o.name and r.integration_request_service = 'RMS Retail POS'
				and r.status = 'Completed'
			) or coalesce(o.pos_invoice, '') != '' or coalesce(o.table_reservation, '') != ''
			or exists (select 1 from `tabPOS Order Payment` p where p.parent = o.name and p.amount != 0)
			or exists (select 1 from `tabPOS Order Guest Check` g where g.parent = o.name
				and (g.status = 'Paid' or coalesce(g.pos_invoice, '') != '')))
			order by o.name limit 1
		""", self.name)
		if blocking:
			frappe.throw(_("Finish or cancel order {0} before closing the shift.").format(blocking[0][0]))

	def validate_status_change(self):
		previous = self.get_doc_before_save()
		if not previous:
			if self.status != "Open":
				frappe.throw(_("A new Cashier Session must start Open."))
			return

		if previous.status == "Closed" and self.status != "Closed":
			frappe.throw(_("A closed Cashier Session cannot be reopened."))
		if previous.status == "Open" and self.status not in ("Open", "Closing"):
			frappe.throw(_("Use the session close workflow to change its status."))
		if previous.status == "Closing" and self.status not in ("Closing", "Closed"):
			frappe.throw(_("A session being closed cannot return to Open."))

		if previous.status == "Open" and self.status == "Closing":
			# Document.save has locked the session, as have checkout staging and its worker.
			checkouts = self.unresolved_retail_checkouts(for_update=True)
			if checkouts:
				references = ", ".join(row.reference_docname for row in checkouts)
				frappe.throw(_("Resolve {0} retail checkout(s) before closing this shift. Refresh shift reconciliation to see their status. {1}").format(len(checkouts), references))

		if self.status == "Closed":
			if not self.pos_opening_entry or not self.pos_closing_entry:
				frappe.throw(_("Link the standard ERPNext POS Opening and Closing Entries before closing the session."))
			if frappe.db.get_value("POS Opening Entry", self.pos_opening_entry, "status") != "Closed":
				frappe.throw(_("The ERPNext POS Closing Entry has not completed invoice consolidation yet."))
			if frappe.db.get_value("POS Closing Entry", self.pos_closing_entry, "status") != "Submitted":
				frappe.throw(_("The ERPNext POS Closing Entry must be successfully submitted before closing the session."))
			if any(row.actual_amount is None for row in self.payments):
				frappe.throw(_("Enter an Actual Amount for every payment method before closing."))
			self.validate_no_open_orders()
			if frappe.db.exists("POS Return", {"cashier_session": self.name, "status": "Pending Approval", "docstatus": ["<", 2]}):
				frappe.throw(_("Approve or reject every pending POS Return before closing the session."))
			if frappe.db.exists("Shift Expense", {"cashier_session": self.name, "status": "Pending Approval"}):
				frappe.throw(_("Approve or reject every pending Shift Expense before closing the session."))
			if not self.closed_at:
				self.closed_at = now_datetime()

	def unresolved_retail_checkouts(self, *, for_update=False, include_payload=False):
		fields = ["name", "reference_docname", "modified", "status", "error"]
		if include_payload:
			fields.append("data")
		requests = frappe.db.get_values(checkout_queue.REQUEST, {
			"integration_request_service": checkout_queue.SERVICE, "request_id": self.name,
			"status": ["in", ["Queued", "Failed"]],
		}, fields, as_dict=True, order_by="creation asc", for_update=for_update)
		# A cashier can recover a failed F4 checkout with a direct F1 save.
		prefix = checkout_queue.SERVICE + "-"
		keys = [row.name.removeprefix(prefix) for row in requests if row.status == "Failed"]
		posted = set(frappe.db.get_values("POS Invoice", {
			"rms_retail_key": ["in", keys], "rms_retail_session": self.name, "docstatus": 1,
		}, "rms_retail_key", pluck=True, for_update=for_update)) if keys else set()
		return [row for row in requests if row.status == "Queued" or row.name.removeprefix(prefix) not in posted]

	def begin_closing(self, reviewed_checkouts=None):
		frappe.db.sql("select name from `tabCashier Session` where name = %s for update", self.name)
		self.reload()
		if self.status != "Open":
			frappe.throw(_("Only an Open session can begin closing."))
		if reviewed_checkouts:
			failed = {row.name: str(row.modified) for row in self.unresolved_retail_checkouts(for_update=True)
				if row.status == "Failed"}
			if not isinstance(reviewed_checkouts, dict) or any(
				name not in failed or failed[name] != version for name, version in reviewed_checkouts.items()
			):
				frappe.throw(_("A reviewed checkout has changed. Refresh shift reconciliation."))
			for name in reviewed_checkouts:
				frappe.db.set_value(checkout_queue.REQUEST, name, "status", "Cancelled")
		if frappe.db.exists("POS Invoice", {"rms_retail_session": self.name, "docstatus": 0}):
			frappe.throw(_("Finish or discard held retail invoices before closing."))
		self.validate_no_open_orders()
		if frappe.db.exists("POS Return", {"cashier_session": self.name, "status": "Pending Approval", "docstatus": ["<", 2]}):
			frappe.throw(_("Approve or reject every pending POS Return before beginning session close."))
		if frappe.db.exists("Shift Expense", {"cashier_session": self.name, "status": "Pending Approval"}):
			frappe.throw(_("Approve or reject every pending Shift Expense before beginning session close."))
		self.status = "Closing"
		self.save(ignore_permissions=True)

	def hand_over(self):
		"""Settle the drawer once the count is final. `closed_at` frees it for the next shift."""
		if self.treasury and not self.closing_journal:
			# Same transaction as the caller's save, so a retried close cannot post twice.
			self.update_expected_amounts()
			self.closing_journal = treasury.post_closing(self)
			self.cash_left = flt(treasury.cash_total(self, "actual_amount") - flt(self.deposit_amount), 2)
		self.closed_at = self.closed_at or now_datetime()

	def finish_closing(self):
		if self.status != "Closing":
			frappe.throw(_("The session must be in Closing status."))
		self.hand_over()
		self.status = "Closed"
		self.save(ignore_permissions=True)


def on_doctype_update():
	frappe.db.add_index("Integration Request", ["request_id", "integration_request_service", "status"], "rms_shift_checkout")
