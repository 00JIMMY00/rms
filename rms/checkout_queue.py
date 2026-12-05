"""Durable invoice work for retail checkouts that also queue a thermal receipt."""

import json

import frappe
from frappe import _
from frappe.utils import strip_html

SERVICE = "RMS Retail Checkout"
QUEUE = "rms_checkout"
REQUEST = "Integration Request"
FIELDS = ("name", "request_id", "owner", "status", "reference_docname", "data", "output", "error", "modified")


def get_request(cart_key, *, for_update=False):
	return _request(f"{SERVICE}-{cart_key}", for_update=for_update)


def _request(name, *, for_update=False):
	return frappe.db.get_value(
		REQUEST, {"name": name, "integration_request_service": SERVICE}, FIELDS,
		as_dict=True, for_update=for_update,
	)


def require_idle(cart_key):
	request = get_request(cart_key, for_update=True)
	if request and request.status == "Queued" and frappe.flags.rms_checkout_request != request.name:
		frappe.throw(_("This invoice is already queued for saving. Resume checkout to check its status."))


def stage(cart_key, session, print_job, payload, previous=None):
	values = dict(
		status="Queued",
		reference_doctype="Print Dispatch Job",
		reference_docname=print_job,
		data=frappe.as_json(payload),
		error=None,
	)
	if previous:
		name = previous.name
		frappe.db.set_value(REQUEST, name, values)
	else:
		name = f"{SERVICE}-{cart_key}"
		doc = frappe.get_doc(dict(doctype=REQUEST, integration_request_service=SERVICE, request_id=session.name, **values))
		doc.flags._name = name
		doc.insert(ignore_permissions=True)
	frappe.db.after_commit.add(lambda: wake(name))
	return _request(name)


def result(request):
	from rms.api import thermal_print

	return dict(
		name=request.name,
		status=request.status,
		pos_invoice=json.loads(request.output)["pos_invoice"] if request.output else None,
		error=request.error,
		job=thermal_print.job_status(frappe.get_doc(thermal_print.JOB, request.reference_docname)),
	)


@frappe.whitelist(methods=["POST"])
def status(name):
	from rms.api import pos

	request = _request(name)
	if not request or request.owner != frappe.session.user:
		frappe.throw(_("Choose a checkout started by this cashier."), frappe.PermissionError)
	pos.assert_store_access(frappe.db.get_value("Cashier Session", request.request_id, "store"))
	return result(request)


def wake(name):
	try:
		job_id = "rms-checkout-" + name.removeprefix(f"{SERVICE}-")
		frappe.enqueue("rms.checkout_queue.save_invoice", queue=QUEUE, name=name, job_id=job_id, deduplicate=True)
	except Exception:
		frappe.logger(QUEUE).exception("Checkout wake-up failed; recovery will resume %s", name)


def recover():
	for name in frappe.get_all(
		REQUEST, filters={"integration_request_service": SERVICE, "status": "Queued"}, pluck="name"
	):
		wake(name)


def save_invoice(name):
	from rms.api import retail_invoice
	from rms.api.retail_register import current_session

	session = frappe.db.get_value(REQUEST, name, "request_id")
	if not session:
		return
	# Use the same lock order as the register, without locking the print job.
	frappe.db.get_value("Cashier Session", session, "status", for_update=True)
	request = _request(name, for_update=True)
	if not request or request.status != "Queued":
		return
	actor = frappe.session.user
	frappe.set_user(request.owner)
	frappe.flags.rms_checkout_request = name
	try:
		payload = json.loads(request.data)
		if current_session(payload["cart"]["store"]).name != session:
			frappe.throw(_("The original cashier session is no longer open."))
		invoice = retail_invoice.save(**payload)
		frappe.db.set_value(REQUEST, name, {"status": "Completed", "output": frappe.as_json(invoice), "data": None})
	except (frappe.QueryDeadlockError, frappe.QueryTimeoutError) as exc:
		raise frappe.RetryBackgroundJobError from exc
	except frappe.RetryBackgroundJobError:
		raise
	except Exception as exc:
		frappe.db.rollback()
		if isinstance(exc, (frappe.ValidationError, frappe.PermissionError)):
			message = strip_html(str(exc))
		else:
			message = _("The invoice could not be saved. Retry checkout.")
			frappe.log_error(title=f"Invoice save failed for {name}", reference_doctype=REQUEST, reference_name=name)
		current = _request(name, for_update=True)
		if current and current.status == "Queued" and current.modified == request.modified:
			frappe.db.set_value(REQUEST, name, {"status": "Failed", "error": message})
	finally:
		frappe.flags.pop("rms_checkout_request", None)
		frappe.set_user(actor)
