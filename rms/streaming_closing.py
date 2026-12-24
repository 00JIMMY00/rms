"""Receive a completed POS closing without consolidating its invoices twice."""

import frappe
from frappe import _
from erpnext.accounts.doctype.pos_closing_entry.pos_closing_entry import POSClosingEntry

from rms.streaming_replica import linked, same, require


def upstream_closing(doc):
	from arab_streaming.streaming.context import replay_source

	return bool(
		doc.doctype == "POS Closing Entry"
		and frappe.conf.get("arab_streaming_site_role") == "Master"
		and replay_source()
	)


class RMSPOSClosingEntry(POSClosingEntry):
	def _submit(self):
		try:
			return super()._submit()
		except frappe.PermissionError:
			raise
		except Exception as exc:
			previous = self.get_doc_before_save()
			if previous and self._action == "submit" and not upstream_closing(self):
				message = str(exc) if isinstance(exc, frappe.ValidationError) else ""
				message = message or _("An unexpected error prevented POS closing. Check the Error Log.")
				# Synchronous consolidation rolls back to Draft. ERPNext only
				# saves its failure message when a submitted closing survives.
				frappe.db.after_rollback.add(
					lambda: record_draft_closing_error(previous.name, previous.modified, message)
				)
			raise

	def validate_session_invoices_are_included(self):
		# A queued closing submits after the cashier's next shift has started selling.
		# ERPNext looks up to now; a counted shift only owns invoices up to its count.
		if not frappe.db.exists("Cashier Session", {"pos_closing_entry": self.name, "closed_at": ["is", "set"]}):
			return super().validate_session_invoices_are_included()
		from erpnext.accounts.doctype.pos_closing_entry.pos_closing_entry import get_session_invoices

		included = {row.pos_invoice for row in self.pos_transactions}
		missing = [row.name for row in get_session_invoices(
			self.period_start_date, self.period_end_date, self.pos_profile, self.user) if row.name not in included]
		require(not missing, f"Invoices {', '.join(missing[:10])} of this shift are not in its POS Closing Entry.")

	def before_update_after_submit(self):
		if upstream_closing(self):
			self.drop_branch_error()
			self.validate_replica()

	def drop_branch_error(self):
		"""A failed attempt at the branch is not a Master error.

		ERPNext refuses to change this text after submission, so a closing that failed
		once and was retried could otherwise never be updated here.
		"""
		previous = self.get_doc_before_save()
		if previous and previous.error_message:
			frappe.db.set_value(self.doctype, self.name, "error_message", None, update_modified=False)
		self.error_message = None

	def validate_replica(self):
		opening = linked("POS Opening Entry", self.pos_opening_entry)
		for key in ("company", "pos_profile", "user"):
			same(self.get(key), opening.get(key))
		require(
			self.status in ("Submitted", "Cancelled"),
			"Only a completed POS closing can be replicated.",
		)
		self.validate_duplicate_pos_invoices()
		for row in self.pos_transactions:
			invoice = linked("POS Invoice", row.pos_invoice)
			same(invoice.company, self.company)
			same(invoice.pos_profile, self.pos_profile)
			same(invoice.docstatus, 1)
			# Consolidation already ran on the owning branch. Its Sales Invoice
			# is transferred through the native financial controller separately.
			if self.status == "Submitted":
				merged = linked("Sales Invoice", invoice.consolidated_invoice)
				same(merged.company, self.company)
				same(merged.docstatus, 1)
				require(
					any(item.pos_invoice == invoice.name for item in merged.items),
					"The consolidated Sales Invoice does not contain this POS Invoice.",
				)

	def validate(self):
		if upstream_closing(self):
			self.error_message = None
			self.validate_replica()
		else:
			super().validate()
			previous = self.get_doc_before_save()
			if self.docstatus == 0:
				self.error_message = previous.error_message if previous else None
			elif getattr(self, "_action", None) == "submit":
				self.error_message = None

	def on_submit(self):
		if upstream_closing(self):
			self.validate_replica()
		else:
			super().on_submit()

	def on_cancel(self):
		if upstream_closing(self):
			self.validate_replica()
		else:
			super().on_cancel()


def record_draft_closing_error(name, modified, message):
	try:
		current = frappe.db.get_value("POS Closing Entry", name, ["docstatus", "modified"],
			as_dict=True, for_update=True)
		if current and current.docstatus == 0 and current.modified == modified:
			frappe.db.set_value("POS Closing Entry", name, "error_message", message, update_modified=False)
			frappe.publish_realtime("rms_pos_closing_failed", {"name": name},
				doctype="POS Closing Entry", docname=name, after_commit=True)
		frappe.db.commit()
	except Exception:
		frappe.logger().exception("Could not record POS Closing Entry failure for %s", name)


def capture_native_change(doc, method=None):
	"""Native consolidation uses db_set: capture its committed business state."""
	# Arab Streaming 0.2.9 owns native db_set changes. Ordinary ORM lifecycle
	# callbacks are already captured by its on_update/on_submit/on_cancel hooks.
	if getattr(doc, "_arab_streaming_dbset_before", None) is not None or getattr(doc, "_action", None) in (
		"save", "submit", "cancel", "update_after_submit"
	):
		return
	if doc.docstatus and doc.doctype in ("POS Closing Entry", "POS Invoice"):
		from arab_streaming.streaming.outbox import capture

		capture(doc, "on_cancel" if doc.docstatus == 2 else "on_update_after_submit")


def preserve_invoice_rounding(doc, method=None):
	from arab_streaming.streaming.context import replay_source
	from rms.pos_rounding import round_pos_payable
	from frappe.utils import flt

	if not (
		replay_source()
		and frappe.conf.get("arab_streaming_site_role") == "Master"
		and doc.flags.get("streaming_target_docstatus")
	):
		return
	# Preserve the source payable even if the Brand rounding choice changed
	# after this historical invoice was posted. Never trust a posted flag alone.
	for choice in ("No Rounding", "Nearest", "Round Up", "Round Down"):
		if (
			abs(
				flt(round_pos_payable(doc.grand_total, choice)) - flt(doc.rounded_total)
			)
			< 0.005
		):
			doc.flags.rms_pos_rounding_method = choice
			return
	require(
		False,
		"The replicated invoice payable does not match a supported rounding rule.",
	)
