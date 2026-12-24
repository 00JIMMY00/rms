import json
from pathlib import Path
from urllib.parse import urlencode

import frappe
from frappe.sessions import get_csrf_token

from rms.cashier_access import profile

no_cache = 1
sitemap = 0


def get_context(context):
	if frappe.session.user == "Guest":
		request = frappe.local.request
		path = (request.full_path if request.query_string else request.path) if request else "/retail-pos"
		frappe.redirect("/login?" + urlencode({"redirect-to": path}))
	from rms.registers import RESERVED, get_device, stores_requiring_link

	parts = frappe.local.request.path.strip("/").split("/")
	register = parts[1] if len(parts) > 1 and parts[0] == "retail-pos" and parts[1] not in RESERVED else ""
	device = get_device(register) if register else None
	pos_user = profile(allow_locked=True)
	context.register_language = "ar" if frappe.local.lang == "ar" else "en"
	context.link_stores = [] if device else stores_requiring_link(pos_user.name)
	if context.link_stores:
		context.can_configure = frappe.has_permission("Store", "read")
		return
	context.register_id = register
	context.register_printer = bool(device and device.printer)
	context.terminal_locked = bool(pos_user.terminal_locked)
	assets = Path(frappe.get_app_path("rms", "public", "retail-pos", "manifest.json"))
	entry = json.loads(assets.read_text())["src/main.tsx"]
	context.update(
		entry=entry["file"],
		styles=entry.get("css", []),
		token=get_csrf_token(),
		operator=frappe.session.user,
		operator_name=frappe.get_cached_value("User", frappe.session.user, "full_name"),
	)
	frappe.db.commit()
