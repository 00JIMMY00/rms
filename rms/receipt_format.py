"""Desk-editable HTML receipt, frozen at the time the original is requested."""

import base64
import io
from functools import lru_cache
from pathlib import Path
from threading import Lock

import frappe
from bs4 import BeautifulSoup
from PIL import Image, ImageChops

NAME = "RMS XP80 Thermal Receipt"
_pdfium_lock = Lock()


def install():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({"Print Format": [{
		"fieldname": "rms_thermal_bottom_margin_mm",
		"label": "Receipt bottom spacing (mm)",
		"fieldtype": "Float",
		"default": "8",
		"non_negative": 1,
		"insert_after": "html",
		"depends_on": "eval:doc.doc_type == 'POS Invoice' && !doc.raw_printing",
		"description": "Extra blank paper after the last line on the thermal receipt.",
	}]}, update=True)
	if frappe.db.exists("Print Format", NAME):
		return
	templates = Path(__file__).parent / "templates"
	frappe.get_doc(
		dict(
			doctype="Print Format",
			name=NAME,
			doc_type="POS Invoice",
			module="RMS",
			standard="No",
			custom_format=1,
			print_format_type="Jinja",
			html=(templates / "xp80_receipt.html").read_text(),
			css=(templates / "xp80_receipt.css").read_text(),
		)
	).insert(ignore_permissions=True)


@lru_cache(maxsize=16)
def _image_data_uri(path, revision):
	# The file identity in the cache key changes on replacement or in-place edits.
	with Image.open(path) as logo:
		logo.thumbnail((576, 576))
		buf = io.BytesIO()
		logo.convert("RGBA").save(buf, format="PNG")
	return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def snapshot(invoice, store, cashier, table=None, guest=None, *, checkout_preview=False):
	selected = (
		frappe.db.get_value("POS Profile", invoice.pos_profile, "print_format")
		if invoice.pos_profile
		else None
	)
	fmt = frappe.get_doc("Print Format", NAME if checkout_preview and selected == "Standard" else selected or NAME)
	if (
		fmt.disabled
		or fmt.doc_type != "POS Invoice"
		or fmt.raw_printing
		or fmt.print_format_type != "Jinja"
		or not fmt.html
	):
		frappe.throw(
			f"{fmt.name}: choose an enabled POS Invoice HTML/Jinja Print Format for the thermal printer."
		)
	content = frappe.render_template(
		fmt.html,
		dict(
			doc=invoice,
			cashier=cashier,
			table=table,
			guest=guest,
			store_title=frappe.db.get_value("Store", store, "title") or store,
		),
	)
	html = BeautifulSoup(content, "html.parser")
	for img in html.find_all("img", src=True):
		src = img["src"]
		if src.startswith("data:image/"):
			continue
		if not src.startswith(("/files/", "/private/files/")):
			frappe.throw("Use a site File for thermal receipt images.")
		file = frappe.get_doc("File", {"file_url": src})
		path = Path(file.get_full_path()).resolve()
		stat = path.stat()
		img["src"] = _image_data_uri(path, (stat.st_dev, stat.st_ino, stat.st_ctime_ns, stat.st_size))
	return dict(format=fmt.name, revision=str(fmt.modified), html=str(html), css=fmt.css or "",
		bottom_margin_mm=frappe.utils.flt(fmt.rms_thermal_bottom_margin_mm))


def bitmap(slip, width):
	import pypdfium2 as pdfium
	from weasyprint import HTML
	from weasyprint.urls import URLFetcher

	width = int(width)
	page = (
		f"<style>body{{margin:0}}{slip['css']} @page{{size:{width}px 1400px;margin:0}}</style>"
		f"<div class='print-format'>{slip['html']}</div>"
	)
	# This PDF lives only until rasterization. Skip font subsetting and stream
	# compression intended for PDFs that will be stored or downloaded.
	pdf = HTML(string=page, url_fetcher=URLFetcher(allowed_protocols=["data"])).write_pdf(
		full_fonts=True, uncompressed_pdf=True
	)
	bands = []
	with _pdfium_lock, pdfium.PdfDocument(pdf) as document:
		for page in document:
			try:
				pixels = page.render(scale=4 / 3)
				try:
					im = pixels.to_pil().convert("L")
				finally:
					pixels.close()
				bounds = ImageChops.invert(im).getbbox()
				if bounds:
					bands.append(im.crop((0, 0, width, bounds[3])).convert("1"))
			finally:
				page.close()
	if not bands:
		raise ValueError("The thermal Print Format produced a blank receipt.")
	# The XP-80 advances eight raster rows per millimetre. Add spacing after trimming the PDF.
	bottom_padding = round(max(0, slip.get("bottom_margin_mm", 0)) * 8)
	image = Image.new("1", (width, sum(b.height for b in bands) + bottom_padding), 1)
	top = 0
	for band in bands:
		image.paste(band, (0, top))
		top += band.height
	return image
