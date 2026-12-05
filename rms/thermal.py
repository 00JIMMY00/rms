"""Version 1 of the bilingual 80 mm receipt, stored as immutable printable lines."""

import base64
import io
import json
import struct
from functools import lru_cache

import frappe
from PIL import Image, ImageDraw, ImageFont


def line(text, style="body", value=""):
	return [style, str(text or ""), str(value)]


def kitchen_lines(job):
	area = (
		frappe.db.get_value("Preparation Area", job.preparation_area, "title")
		if job.preparation_area
		else None
	)
	rows = [line(area or job.store, "heading")]
	if job.document_type != "Kitchen Ticket":
		return rows + [line(job.document_name), line(job.payload or "")]
	ticket = frappe.get_doc("Kitchen Ticket", job.document_name)
	order = frappe.get_doc("POS Order", ticket.pos_order)
	rows.extend(
		[
			line(order.dining_table or order.order_type, "heading"),
			line(order.name),
			line(ticket.name, "small"),
		]
	)
	if (job.payload or "").startswith("CANCEL") or ticket.status == "Cancelled":
		rows.append(line("إلغاء / CANCELLATION", "heading"))
	if (job.payload or "").startswith("CANCEL "):
		return rows + [line(job.payload)]
	for item in ticket.items:
		title = frappe.db.get_value("Selling Product", item.selling_product, "title")
		rows.append(line(f"{item.qty:g} × {title or item.selling_product}", "item"))
		for note in (item.modifier_summary, item.notes):
			if note:
				rows.append(line(note, "small"))
	return rows


@lru_cache(maxsize=12)
def font(size, bold):
	# DejaVu Sans supports both Arabic shaping and Latin; require RAQM for bidi.
	name = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
	return ImageFont.truetype(name, size, layout_engine=ImageFont.Layout.RAQM)


def wrap(text, face, width):
	for paragraph in text.splitlines() or [""]:
		current = ""
		for word in paragraph.split():
			candidate = (current + " " + word).strip()
			if face.getlength(candidate) <= width:
				current = candidate
				continue
			if current:
				yield current
			current = ""
			for char in word:
				if current and face.getlength(current + char) > width:
					yield current
					current = ""
				current += char
		yield current


def raster(rows, width):
	"""A single bit-packed bitmap drives both preview and ESC/POS output."""
	width = int(width)
	if width not in (512, 576):
		raise ValueError("Choose a supported thermal width (512 or 576 dots).")
	bands = []
	for style, text, value in rows:
		face = font(
			{"heading": 34, "item": 30, "total": 27, "small": 20}.get(style, 24),
			style in ("heading", "item", "total"),
		)
		margin = 16 if style == "small" else 6
		value_width = int(face.getlength(value)) + 16 if value else 0
		budget = width - margin * 2 - value_width
		if budget < width // 3:
			bands.extend(raster_lines(text, face, width, margin, style))
			bands.extend(raster_lines(value, face, width, margin, "right"))
			continue
		for idx, part in enumerate(wrap(text, face, budget)):
			band = Image.new("1", (width, 14 if style == "rule" else face.size + 15), 1)
			draw = ImageDraw.Draw(band)
			if style == "rule":
				draw.line((6, 7, width - 6, 7), fill=0)
			else:
				center = style in ("heading", "center")
				draw.text(
					(width // 2 if center else margin, 3),
					part,
					font=face,
					anchor="mt" if center else "lt",
					fill=0,
				)
				if idx == 0 and value:
					draw.text((width - margin, 3), value, font=face, anchor="rt", fill=0)
			bands.append(band)
	result = Image.new("1", (width, max(1, sum(b.height for b in bands))), 1)
	y = 0
	for band in bands:
		result.paste(band, (0, y))
		y += band.height
	return result


def raster_lines(text, face, width, margin, style):
	for part in wrap(text, face, width - margin * 2):
		band = Image.new("1", (width, face.size + 15), 1)
		right = style == "right"
		ImageDraw.Draw(band).text(
			(width - margin if right else margin, 3), part, font=face, anchor="rt" if right else "lt", fill=0
		)
		yield band


def job_bitmap(job):
	from rms import receipt_format

	data = frappe.db.get_value("Print Dispatch Job", job.copy_of, "bitmap") if job.copy_of else None
	if data:
		body = decode_bitmap(data)
	else:
		slip = json.loads(job.snapshot)
		if isinstance(slip, list):
			return raster(slip, job.dot_width)
		body = receipt_format.bitmap(slip, job.dot_width)
	if not job.copy_of:
		return body
	header = raster([line("نسخة / COPY", "heading")], body.width)
	page = Image.new("1", (body.width, header.height + body.height), 1)
	page.paste(header)
	page.paste(body, (0, header.height))
	return page


def encode_bitmap(image):
	out = io.BytesIO()
	image.save(out, format="PNG")
	return base64.b64encode(out.getvalue()).decode("ascii")


def decode_bitmap(data):
	return Image.open(io.BytesIO(base64.b64decode(data))).convert("1")


def commands(image):
	result = bytearray(b"\x1b@")
	for top in range(0, image.height, 128):
		band = image.crop((0, top, image.width, min(top + 128, image.height)))
		result.extend(b"\x1dv0\x00" + struct.pack("<HH", band.width // 8, band.height))
		result.extend(band.tobytes().translate(INVERT))
	return bytes(result) + b"\n\n\n\x1dV\x00"


INVERT = bytes(reversed(range(256)))
