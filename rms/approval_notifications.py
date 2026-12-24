"""Private, read-only approval summaries for the notification popup."""
import re

import frappe
from frappe import _
from frappe.utils import flt, get_datetime, now_datetime
from frappe.utils.password import passlibctx


@frappe.whitelist()
def get_approval_details(challenge_name=None, notification_name=None):
	from rms.api import pos
	from rms.retail_approval import ACTIONS
	if notification_name:
		notice=frappe.get_doc('Notification Log',notification_name)
		if notice.for_user != frappe.session.user or notice.document_type != 'Approval Challenge':
			frappe.throw(_('This approval notification is not addressed to you.'),frappe.PermissionError)
		if challenge_name and challenge_name != notice.document_name:
			frappe.throw(_('Notification does not match this approval.'),frappe.PermissionError)
		challenge_name=notice.document_name
	doc=frappe.get_doc('Approval Challenge',challenge_name)
	if doc.approver != frappe.session.user:
		frappe.throw(_('Only the selected approver can view this approval code.'),frappe.PermissionError)
	if doc.action in ACTIONS:
		if not (frappe.db.exists("POS User", {"user": doc.approver, "enabled": 1, "is_authorizer": 1})
			and pos._user_has_store_access(doc.approver, doc.store)):
			frappe.throw(_("This retail authorization is unavailable."), frappe.PermissionError)
	else:
		pos.require_pos_role()
		doc.check_permission('read')
	context=frappe.parse_json(doc.operation_payload or '{}')
	payload=context.get('payload') or {}
	is_snapshot=bool(payload.get('currency') and 'total_before' in payload)
	if doc.action == 'Post Shift Expense':
		expense=frappe.get_doc('Shift Expense',doc.subject_name)
		payload=dict(amount=expense.amount,currency=expense.currency,comment=expense.remarks,category=expense.expense_category,mode_of_payment=expense.mode_of_payment,items=[])
	if payload.get('action_reason'):
		payload['reason']=frappe.db.get_value('POS Action Reason',payload['action_reason'],'reason') or payload['action_reason']
	if not payload.get('currency'):
		payload['currency']=frappe.db.get_value('Company',frappe.db.get_value('Store',doc.store,'company'),'default_currency')
	if doc.action=='POS Return':payload['amount']=sum(flt(row.get('amount')) for row in payload.get('payments',[]))
	expired=not doc.expires_at or get_datetime(doc.expires_at)<=now_datetime()
	code=None
	if doc.status=='Issued' and not expired:
		logs=frappe.get_all('Notification Log',filters=dict(for_user=doc.approver,document_type='Approval Challenge',document_name=doc.name),fields=['name','subject','title'],order_by='creation desc',limit=5)
		for row in logs:
			for candidate in re.findall(r'(?<!\d)\d{6}(?!\d)',(row.title or '')+' '+(row.subject or '')):
				if doc.code_hash and passlibctx.verify(candidate,doc.code_hash):
					code=candidate;break
			if code:break
	if notification_name:
		frappe.db.set_value('Notification Log',notification_name,'read',1,update_modified=False)
	return dict(name=doc.name,action=doc.action,subject=context.get('subject',doc.subject_name) if doc.action in ACTIONS else doc.subject_name,subject_doctype=doc.subject_doctype,
		store=doc.store,requester=doc.requester,requester_name=frappe.db.get_value('User',doc.requester,'full_name') or doc.requester,
		created_at=str(doc.creation),expires_at=str(doc.expires_at),status=('Expired' if expired else doc.status) if doc.status=='Issued' else doc.status,
		code=code,payload=payload,historical_snapshot=is_snapshot, remaining_seconds=max(0,int((get_datetime(doc.expires_at)-now_datetime()).total_seconds())) if doc.expires_at else 0)
