"""Receipt data carried by normal POS responses for rendering on the register."""

import frappe
from rms import receipt_format, thermal

from rms.thermal import kitchen_lines


def usb_device(device):
	return bool(
		device
		and frappe.db.get_value("Network Printer Settings", device, "rms_delivery_channel")
		== "Workstation USB"
	)


def selected(device=None):
	request = getattr(frappe.local, "request", None)
	return bool(request and request.headers.get("X-RMS-Workstation-Print") == "1") or usb_device(device)


def slip(reference, store, rows, identifier):
	return dict(id=identifier, reference=reference, store=store, rows=rows)


def invoice_slip(invoice, session, order=None, guest=None, *, checkout_token=None, checkout_reference=None):
	from rms.print_queue import key

	store = session.store
	reference = dict(
		id=f"checkout:{checkout_token}" if checkout_token else f"invoice:{invoice.name}",
		reference=checkout_reference if checkout_token else invoice.name,
		store=store,
	)
	request = getattr(frappe.local, "request", None)
	width = 576 if request and request.headers.get("X-RMS-Thermal-Width") == "576" else 512
	try:
		snapshot = receipt_format.snapshot(
			invoice, store, session.user, order.dining_table if order else None, guest,
			checkout_preview=bool(checkout_token),
		)
		if checkout_token:
			snapshot["html"] = (
				'<p style="text-align:center;font-weight:bold">'
				'بانتظار الحفظ / Pending save</p>' + snapshot["html"]
			)
		# Cache by rendered content so format, logo, or document changes invalidate the bitmap.
		cache_key = "rms:receipt-raster:" + key(snapshot, width)
		bitmap = frappe.cache.get_value(cache_key)
		if not bitmap:
			bitmap = thermal.encode_bitmap(receipt_format.bitmap(snapshot, width))
			frappe.cache.set_value(cache_key, bitmap, expires_in_sec=300)
		return dict(reference, format=snapshot["format"], bitmap=bitmap, width=width)
	except (frappe.ValidationError, frappe.DoesNotExistError) as error:
		return dict(reference, error=str(error))
	except Exception:
		frappe.log_error(title=f"Could not prepare local receipt {reference['reference']}")
		return dict(reference, error="Could not render the selected POS Profile print format.")


def kitchen(values):
	if not usb_device(values["print_device"]):
		frappe.get_doc(values).insert(ignore_permissions=True)
		return
	if getattr(frappe.local, "request", None):
		frappe.response.setdefault("rms_local_slips", []).append(
			slip(
				values["document_name"],
				values["store"],
				kitchen_lines(frappe._dict(values)),
				values["idempotency_key"],
			)
		)


def order_checks(order, checks=None, *, include_guests=True):
	from rms.api import pos
	from rms.api.thermal_print import settings
	from rms.print_queue import key

	if getattr(order, "status", None) not in (
		"Confirmed",
		"In Preparation",
		"Ready",
	) or pos.has_unconfirmed_items(order):
		return
	profile = frappe.db.get_value("Cashier Session", order.cashier_session, "pos_profile")
	config = settings(profile)
	if not config or not config.local_usb or not pos.get_pos_capabilities().get("can_reprint_receipts"):
		return
	user = frappe.session.user
	if user != "Administrator" and not ({"System Manager", "POS Manager"} & set(frappe.get_roles(user))):
		if not frappe.db.exists(
			"Cashier Session",
			{
				"name": order.cashier_session,
				"user": user,
				"status": ["in", ["Open", "Closing"]],
			},
		):
			return
	names = ["", *(row.name for row in order.get("guest_checks") or [])] if include_guests else [""]
	content = {}
	for guest in names:
		rows = pos._open_check(order.name, guest or None, thermal_rows=True, checks=checks, order=order)
		content[guest] = slip(order.name, order.store, rows, key("check", order.name, guest, rows))
	return content
