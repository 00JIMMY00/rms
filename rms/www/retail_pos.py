import json
from pathlib import Path

import frappe
from frappe.sessions import get_csrf_token

from rms.cashier_access import profile

no_cache = 1
sitemap = 0


def get_context(context):
	if frappe.session.user == "Guest":
		frappe.redirect("/login?redirect-to=%2Fretail-pos")
	context.terminal_locked = bool(profile(allow_locked=True).terminal_locked)
	assets = Path(frappe.get_app_path("rms", "public", "retail-pos", "manifest.json"))
	entry = json.loads(assets.read_text())["src/main.tsx"]
	context.update(
		entry=entry["file"],
		styles=entry.get("css", []),
		token=get_csrf_token(),
		operator=frappe.session.user,
		operator_name=frappe.get_cached_value("User", frappe.session.user, "full_name"),
		register_language="ar" if frappe.local.lang == "ar" else "en",
	)
	frappe.db.commit()
