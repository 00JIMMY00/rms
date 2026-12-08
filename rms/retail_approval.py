"""Operation-bound authorizations for the standalone retail register."""

import hashlib
import hmac
import secrets
from html import escape

import frappe
from frappe import _
from frappe.utils import add_to_date, get_datetime, now_datetime
from frappe.utils.password import (
	get_decrypted_password,
	get_encryption_key,
	passlibctx,
	set_encrypted_password,
)

from rms.api.retail_credit import fingerprint
from rms.approval_delivery import can_resend, delivery_result, revoke, wants_resend
from rms.cashier_access import profile

DISCOUNT = "Retail Discount"
RETURN = "Retail Invoice Return"
RECEIPTLESS = "Retail Return Without Invoice"
ACTIONS = (DISCOUNT, RETURN, RECEIPTLESS)
PASSWORD = "discount_approval_password"


def card_hash(value):
	if not isinstance(value, str) or not value.strip() or len(value) > 256:
		frappe.throw(_("Scan a valid approval card."))
	return hmac.new(
		get_encryption_key().encode(), b"rms-approval-card:" + value.strip().encode(), hashlib.sha256
	).hexdigest()


@frappe.whitelist(methods=["POST"])
def bind_card(name, pwd):
	doc = frappe.get_doc("POS User", name, for_update=True)
	doc.check_permission("write")
	if not doc.enabled or not doc.is_authorizer:
		frappe.throw(_("Enable this retail authorizer first."))
	digest = card_hash(pwd)
	if frappe.db.exists("POS User", {"approval_card_hash": digest, "name": ["!=", name]}):
		frappe.throw(_("This card is already assigned to another authorizer."))
	doc.db_set("approval_card_hash", digest)


@frappe.whitelist(methods=["POST"])
def set_my_password(pwd):
	row = profile()
	doc = frappe.get_doc("POS User", row.name, for_update=True)
	if not doc.is_authorizer or not doc.enabled:
		frappe.throw(_("Only retail authorizers can set an approval password."), frappe.PermissionError)
	if not isinstance(pwd, str) or not pwd.strip() or len(pwd) > 256:
		frappe.throw(_("Enter an approval password of up to 256 characters."))
	set_encrypted_password("POS User", row.name, pwd, PASSWORD)
	# Frappe uses a masked field to retain the __Auth entry on subsequent form saves.
	doc.db_set(PASSWORD, "*****")


def candidates(store, user=None):
	rows = frappe.db.sql(
		"""
		select p.name, p.user, u.full_name, p.approval_card_hash,
			exists(select 1 from `__Auth` a where a.doctype='POS User' and a.name=p.name
				and a.fieldname=%s and a.encrypted=1) as has_password
		from `tabPOS User` p join `tabUser` u on u.name=p.user
		join `tabPOS User Store` s on s.parent=p.name and s.parenttype='POS User'
		where s.store=%s and p.is_authorizer=1 and p.enabled=1 and u.enabled=1
		and p.user!=%s and (%s is null or p.user=%s)
		order by u.full_name, p.user
	""",
		(PASSWORD, store, frappe.session.user, user, user),
		as_dict=True,
	)
	return rows


def eligible(store, user):
	if not user or not (rows := candidates(store, user)):
		frappe.throw(_("Choose a different enabled authorizer in this store."), frappe.PermissionError)
	return rows[0]


def methods(row):
	result = ["OTP"]
	if row.approval_card_hash:
		result.append("Barcode")
	if row.has_password:
		result.append("Password")
	return result


def context(action, session, subject, payload):
	return dict(
		action=action,
		store=session.store,
		cashier_session=session.name,
		requester=frappe.session.user,
		subject=subject,
		payload=payload,
	)


def authorize(ctx, approval=None):
	"""Return either the cashier prompt or a verified challenge. Caller owns the transaction."""
	payload = ctx["payload"]
	digest = fingerprint(ctx)
	if not approval or not approval.get("approver"):
		rows = candidates(ctx["store"])
		return dict(
			requires_manager_authorization=True,
			operation_hash=digest,
			amount=payload["amount"],
			currency=payload["currency"],
			approvers=[dict(user=r.user, full_name=r.full_name or r.user, methods=methods(r)) for r in rows],
		)

	if approval.get("operation_hash") != digest:
		frappe.throw(_("The operation changed. Review the new details and request approval again."))
	row = eligible(ctx["store"], approval["approver"])
	method = approval.get("method")
	if method not in methods(row):
		frappe.throw(_("Choose an available approval method."))
	# Serialize code issue, resend and redemption for this cashier and operation.
	if frappe.db.get_value("Cashier Session", ctx["cashier_session"], "status", for_update=True) != "Open":
		frappe.throw(_("Open your cashier session."))
	now = now_datetime()
	if method == "OTP":
		name = frappe.db.get_value(
			"Approval Challenge",
			dict(
				approval_context_hash=digest,
				approver=row.user,
				status="Issued",
				expires_at=[">", now],
				action=ctx["action"],
			),
			for_update=True,
		)
		doc = frappe.get_doc("Approval Challenge", name, for_update=True) if name else None
		if approval.get("send"):
			if doc:
				if not wants_resend(approval.get("resend")) or not can_resend(doc):
					return delivery_result(doc, row.user)
				revoke(doc)
			code = f"{secrets.randbelow(1000000):06d}"
			doc = new_challenge(ctx, row.user, method, digest, "Issued")
			doc.code_hash = passlibctx.hash(code)
			doc.insert(ignore_permissions=True)
			notify(doc, ctx, code)
			return delivery_result(doc, row.user)
		if not doc or doc.status != "Issued" or get_datetime(doc.expires_at) <= now:
			frappe.throw(_("Request a current approval code for these details."))
	else:
		doc = new_challenge(ctx, row.user, method, digest, "Approved")
	secret = approval.get("pwd")
	if not isinstance(secret, str) or not secret or len(secret) > 256:
		frappe.throw(_("Enter the approval credential."))
	key = frappe.cache.make_key("rms:retail-approval:" + fingerprint([ctx["requester"], row.user, method]))
	attempts = frappe.cache.incr(key)
	if attempts == 1:
		frappe.cache.expire(key, 300)
	if attempts > 5:
		frappe.throw(_("Too many attempts. Try again in five minutes."))
	if method == "OTP":
		valid = passlibctx.verify(secret, doc.code_hash)
	elif method == "Barcode":
		valid = hmac.compare_digest(card_hash(secret), row.approval_card_hash)
	else:
		expected = get_decrypted_password("POS User", row.name, PASSWORD, raise_exception=False)
		valid = bool(expected and hmac.compare_digest(secret.encode(), expected.encode()))
	if not valid:
		frappe.throw(_("Incorrect approval credential."))
	frappe.cache.delete(key)
	doc.status = "Approved"
	doc.flags.from_pos_api = True
	doc.save(ignore_permissions=True)
	return dict(approval=doc.name)


def new_challenge(ctx, approver, method, digest, status):
	is_invoice = ctx["action"] == RETURN
	doc = frappe.get_doc(
		dict(
			doctype="Approval Challenge",
			action=ctx["action"],
			store=ctx["store"],
			subject_doctype="POS Invoice" if is_invoice else "Cashier Session",
			subject_name=ctx["subject"] if is_invoice else ctx["cashier_session"],
			requester=ctx["requester"],
			approver=approver,
			approval_method=method,
			approval_context_hash=digest,
			operation_payload=frappe.as_json(ctx),
			status=status,
			expires_at=add_to_date(now_datetime(), minutes=5),
		)
	)
	doc.flags.from_pos_api = True
	return doc


def notify(doc, ctx, code):
	p = ctx["payload"]
	rows = "".join(
		"<li>{} × {}</li>".format(escape(str(r["title"])), escape(str(r["qty"]))) for r in p["items"]
	)
	details = [
		doc.requester,
		doc.store,
		ctx["subject"],
		p["amount"],
		p["currency"],
		p.get("mode_of_payment"),
		p.get("comment"),
	]
	summary = " · ".join(escape(str(value)) for value in details if value is not None)
	content = f"<p>{summary}</p><ul>{rows}</ul>"
	frappe.get_doc(
		dict(
			doctype="Notification Log",
			type="Alert",
			for_user=doc.approver,
			from_user=doc.requester,
			title=_("Approval code {0} · {1}").format(code, _(doc.action)),
			description=content,
			subject=_(doc.action),
			email_content=_("Open your Frappe notifications to review this request."),
			document_type="Approval Challenge",
			document_name=doc.name,
		)
	).insert(ignore_permissions=True)


def matching_grant(ctx, name):
	if not isinstance(name, str) or not name:
		return None
	row = frappe.db.get_value(
		"Approval Challenge",
		name,
		["name", "action", "status", "approval_context_hash", "approver"],
		as_dict=True,
		for_update=True,
	)
	if (
		row
		and row.status == "Approved"
		and row.action == ctx["action"]
		and row.approval_context_hash == fingerprint(ctx)
		and candidates(ctx["store"], row.approver)
	):
		return row


def require_grant(ctx, name):
	message = _("These details need authorizer approval. Review the operation again.")
	doc = matching_grant(ctx, name)
	if not doc:
		frappe.throw(message)
	return doc


def consume(doc, invoice):
	frappe.db.set_value(
		"Approval Challenge", doc.name, dict(status="Consumed", used_at=now_datetime(), retail_result=invoice)
	)
