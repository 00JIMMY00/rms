"""Receipt data carried by normal POS responses for rendering on the register."""

import frappe
from rms import receipt_format, thermal


def usb_device(device):
	return bool(
		device
		and frappe.db.get_value("Network Printer Settings", device, "rms_delivery_channel")
		== "Workstation USB"
	)


def selected(device=None):
	request = getattr(frappe.local, "request", None)
	return bool(request and request.headers.get("X-RMS-Workstation-Print") == "1") or usb_device(device)


def invoice_slip(invoice, session, *, checkout_token=None, checkout_reference=None):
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
			invoice, store, session.user, checkout_preview=bool(checkout_token)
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
