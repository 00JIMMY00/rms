"""Read the CUPS state of a recorded print submission."""

import json
from urllib.parse import unquote, urlsplit
from zoneinfo import ZoneInfo

import frappe
from frappe import _
from frappe.utils import get_datetime, get_system_timezone

from rms.api.printing import _require_print_manager
from rms.print_queue import JOB, SUBMITTED


@frappe.whitelist(methods=["POST"])
def status(names):
	_require_print_manager()
	names = frappe.parse_json(names)
	if not isinstance(names, list) or len(names) > 20 or not all(isinstance(name, str) for name in names):
		frappe.throw(_("Choose up to 20 print jobs."))
	if not names:
		return {}
	jobs = frappe.get_list(
		JOB,
		filters={"name": ["in", names], "status": ["in", [SUBMITTED, "Sent to printer"]], "spool_job_id": [">", 0]},
		fields=["name", "destination", "spool_job_id", "completed_at"],
	)
	if not jobs:
		return {}
	try:
		import cups
	except ImportError:
		return {}
	connections, printers, results = {}, {}, {}
	for job in jobs:
		try:
			target = json.loads(job.destination or "{}")
			port = int(target.get("port") or 631) if isinstance(target, dict) else 631
		except (TypeError, ValueError):
			continue
		if not isinstance(target, dict) or target.get("print_method") != "System Queue":
			continue
		queue = target.get("queue_name")
		if not queue:
			continue
		server = target.get("server")
		endpoint = (server, port)
		try:
			if endpoint not in connections:
				connections[endpoint] = None
				connections[endpoint] = cups.Connection(host=server, port=port) if server else cups.Connection()
			connection = connections[endpoint]
			if connection is None:
				continue
			attrs = connection.getJobAttributes(job.spool_job_id, requested_attributes=[
				"job-name", "job-printer-uri", "job-state", "job-state-reasons", "job-state-message", "time-at-creation",
			])
			if not matches_submission(job, queue, attrs):
				continue
			state = attrs.get("job-state")
			queue_attrs = {}
			if state in (3, 4, 5, 6):
				printer = (*endpoint, queue)
				if printer not in printers:
					try:
						printers[printer] = connection.getPrinterAttributes(queue)
					except (cups.IPPError, cups.HTTPError, RuntimeError, OSError):
						printers[printer] = {}
				queue_attrs = printers[printer]
			results[job.name] = spooler_status(attrs, queue_attrs)
		except (cups.IPPError, cups.HTTPError, RuntimeError, OSError):
			continue
	return results


def cancel_pending_job(job):
	"""Resolve a prior CUPS handoff before replacing or ignoring it."""
	if job.status not in (SUBMITTED, "Sent to printer"):
		return False
	target = json.loads(job.destination or "{}")
	if target.get("print_method") != "System Queue":
		return False
	if not job.spool_job_id:
		frappe.throw(_("This job has no recorded CUPS job ID. Check the spooler before taking action."))

	import cups

	def live_state():
		try:
			attrs = connection.getJobAttributes(job.spool_job_id)
		except cups.IPPError as error:
			if error.args[0] in (cups.IPP_NOT_FOUND, cups.IPP_GONE):
				return None
			raise
		if not matches_submission(job, target["queue_name"], attrs):
			frappe.throw(_("CUPS no longer identifies this job on the recorded queue. Check the spooler."))
		return attrs.get("job-state")

	try:
		server = target.get("server")
		connection = cups.Connection(host=server, port=int(target.get("port") or 631)) if server else cups.Connection()
		state = live_state()
		if state == 5:
			frappe.throw(_("CUPS is processing this job. Wait for it to finish or stop, then refresh."))
		if state is None or state in (7, 8, 9):
			return False
		if state not in (3, 4, 6):
			frappe.throw(_("CUPS could not confirm whether this job is still pending."))
		connection.cancelJob(job.spool_job_id)
		state = live_state()
		if state not in (None, 7, 8, 9):
			frappe.throw(_("CUPS is still stopping the original job. Refresh its status and try again."))
	except (cups.IPPError, cups.HTTPError, RuntimeError, OSError):
		frappe.throw(_("Could not resolve CUPS job {0}. Check access to the print queue and try again.").format(job.spool_job_id),
			title=_("CUPS queue unavailable"))
	return state in (None, 7)


def matches_submission(job, queue, attrs):
	uri = attrs.get("job-printer-uri") or ""
	if unquote(urlsplit(uri).path.rsplit("/", 1)[-1]) != queue:
		return False
	if attrs.get("job-name"):
		return attrs["job-name"] == job.name
	# Some CUPS servers hide job names. Check submission time to reject a reused job ID.
	if not job.completed_at or not attrs.get("time-at-creation"):
		return False
	submitted_at = get_datetime(job.completed_at).replace(tzinfo=ZoneInfo(get_system_timezone())).timestamp()
	return abs(submitted_at - attrs["time-at-creation"]) < 300


def spooler_status(job, printer):
	state = job.get("job-state")
	reasons = job.get("job-state-reasons") or []
	if isinstance(reasons, str):
		reasons = reasons.split(",")
	printer_stopped = "printer-stopped" in reasons or printer.get("printer-state") == 5
	if state == 6 or (state in (3, 4, 5) and printer_stopped):
		label = _("CUPS stopped")
	else:
		label = {
			3: _("Waiting in CUPS"),
			4: _("Held in CUPS"),
			5: _("Processing in CUPS"),
			7: _("Cancelled in CUPS"),
			8: _("CUPS failed"),
			9: _("CUPS complete · output unverified"),
		}.get(state, _("Submitted · output unverified"))
	message = (
		printer.get("printer-state-message") if state in (3, 4, 5, 6) else None
	) or job.get("job-state-message") or ", ".join(reason for reason in reasons if reason != "none")
	return {"label": label, "color": "green" if state == 9 else "orange", "detail": message}
