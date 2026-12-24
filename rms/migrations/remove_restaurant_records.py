"""Remove restaurant screens, reports and record types; saved rows stay in their database tables."""

import json

import frappe

DOCTYPES = (
	"Kitchen Ticket",
	"Kitchen Ticket Item",
	"Dining Area",
	"Dining Table",
	"Table Reservation",
	"Reservation Payment",
	"Preparation Area",
	"POS User Preparation Area",
	"Selling Product Print Route",
	"POS Order Guest Check",
)
PAGES = ("kitchen-display", "table-management")
REPORTS = (
	"RMS Area Performance",
	"RMS Table Performance",
	"RMS Table Occupancy",
	"RMS Kitchen Performance",
)
CHART = "RMS Table Leaders"
ROLE = "Kitchen Operator"


def execute():
	retire_streaming_rules()
	for workspace in frappe.get_all("Workspace", pluck="name"):
		clean_workspace(frappe.get_doc("Workspace", workspace))
	frappe.db.delete("Dashboard Chart Link", {"chart": CHART})

	for doctype, names in (
		("Dashboard Chart", (CHART,)),
		("Report", REPORTS),
		("Page", PAGES),
		("Role", (ROLE,)),
		("DocType", DOCTYPES),
	):
		for name in names:
			frappe.delete_doc(doctype, name, force=True, ignore_missing=True, ignore_permissions=True)
	frappe.clear_cache()


def retire_streaming_rules():
	if not frappe.db.exists("DocType", "Streaming Rule"):
		return
	for name in frappe.get_all("Streaming Rule", filters={"doctype_name": ["in", DOCTYPES]}, pluck="name"):
		rule = frappe.get_doc("Streaming Rule", name)
		if rule.enabled:
			rule.enabled = 0
			rule.save(ignore_permissions=True)
		rule.delete(ignore_permissions=True, force=True)


def clean_workspace(workspace):
	"""Drop links, shortcuts and charts to removed records, and any card left empty by that."""
	removed = {("DocType", name) for name in DOCTYPES}
	removed |= {("Page", name) for name in PAGES}
	removed |= {("Report", name) for name in REPORTS}

	links, emptied, card, before = [], set(), None, 0

	def close_card():
		if card is None:
			return
		remaining = len(links) - links.index(card) - 1
		if before and not remaining:
			links.remove(card)
			emptied.add(card.label)
		elif before != remaining:
			card.link_count = remaining

	for row in workspace.links:
		if row.type == "Card Break":
			close_card()
			card, before = row, 0
			links.append(row)
			continue
		before += 1
		if (row.link_type, row.link_to) not in removed:
			links.append(row)
	close_card()

	shortcuts = [row for row in workspace.shortcuts if (row.type, row.link_to) not in removed]
	charts = [row for row in workspace.charts if row.chart_name != CHART]
	if (
		len(links) == len(workspace.links)
		and len(shortcuts) == len(workspace.shortcuts)
		and len(charts) == len(workspace.charts)
	):
		return

	dropped = {
		"card": emptied,
		"shortcut": {r.label for r in workspace.shortcuts} - {r.label for r in shortcuts},
		"chart": {CHART},
	}
	content = [
		block
		for block in json.loads(workspace.content or "[]")
		if (block.get("data") or {}).get(f"{block.get('type')}_name") not in dropped.get(block.get("type"), ())
	]
	workspace.set("links", links)
	workspace.set("shortcuts", shortcuts)
	workspace.set("charts", charts)
	workspace.content = json.dumps(content, ensure_ascii=False, separators=(",", ":"))
	workspace.flags.ignore_links = True
	workspace.save(ignore_permissions=True)
