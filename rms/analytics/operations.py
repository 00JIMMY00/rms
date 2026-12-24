"""Operational reporting from saved RMS state and its durable event timestamps."""


from frappe import _
from frappe.utils import cint, flt

from rms.analytics.sales import col


def order_rows(ctx):
	rows = ctx.query("""SELECT o.name AS order_name,o.status,o.store,o.restaurant_brand AS brand,
	 o.order_type,o.customer,o.business_date,
	 o.order_notes,o.creation,o.modified,o.grand_total,o.pos_invoice,cs.user AS cashier,
	 (SELECT MAX(TIMESTAMP(pi.posting_date,pi.posting_time)) FROM `tabPOS Invoice` pi
	 JOIN `tabPOS Invoice Item` pii ON pii.parent=pi.name
	 JOIN `tabPOS Order Item` oi ON oi.name=pii.rms_pos_order_item
	 WHERE oi.parent=o.name AND oi.parenttype='POS Order' AND pi.docstatus=1 AND pi.is_return=0) AS last_payment_at
	 FROM `tabPOS Order` o JOIN `tabStore` s ON s.name=o.store
	 LEFT JOIN `tabCashier Session` cs ON cs.name=o.cashier_session
	 WHERE s.company=%(company)s AND o.store IN %(stores)s
	 AND o.business_date BETWEEN %(from_date)s AND %(to_date)s ORDER BY o.creation""")
	return [dict(r) for r in rows if ctx.accepts(r)]


def notes(ctx):
	orders = order_rows(ctx)
	if not orders:
		return [], []
	lines = ctx.query(
		"""SELECT parent AS order_name,selling_product AS product,notes,qty
	 FROM `tabPOS Order Item` WHERE parenttype='POS Order' AND parent IN %(orders)s
	 AND COALESCE(notes,'') != ''""",
		{"orders": [r["order_name"] for r in orders]},
	)
	by_order = {r["order_name"]: r for r in orders}
	result = [
		{**r, "notes": r["order_notes"], "note_scope": _("Order"), "currency": ctx.currency}
		for r in orders
		if r.get("order_notes")
	]
	for row in lines:
		r = {**by_order[row.order_name], **row, "note_scope": _("Item"), "currency": ctx.currency}
		if ctx.accepts(r):
			result.append(r)
	return [
		col("order_name", "Order", "Link", "POS Order", 180),
		col("business_date", "Business Date", "Date"),
		col("store", "Store", "Link", "Store"),
		col("note_scope", "Note Scope", "Data"),
		col("product", "Selling Product", "Link", "Selling Product"),
		col("notes", "Notes", "Data", width=330),
	], result


def cancellations(ctx):
	rows = ctx.query("""SELECT c.name,c.parent AS order_name,oi.selling_product AS product,c.qty,
	 c.reason,c.comment,c.cancelled_by,c.cancelled_at,c.is_waste,c.waste_stock_entry AS stock_entry,
	 o.store,o.restaurant_brand AS brand,o.order_type,o.customer,
	 p.product_category AS category,p.title AS product_title,s.company,COALESCE(pl.currency,company.default_currency) AS currency,
	 oi.selling_price,oi.modifiers
	 FROM `tabPOS Order Item Cancellation` c JOIN `tabPOS Order` o ON o.name=c.parent
	 JOIN `tabPOS Order Item` oi ON oi.name=c.pos_order_item
	 JOIN `tabStore` s ON s.name=o.store JOIN `tabCompany` company ON company.name=s.company
	 LEFT JOIN `tabSelling Product` p ON p.name=oi.selling_product
	 LEFT JOIN `tabPrice List` pl ON pl.name=oi.price_list
	 WHERE c.parenttype='POS Order' AND COALESCE(c.merged_from,'')='' AND s.company=%(company)s AND o.store IN %(stores)s
	 AND c.cancelled_at >= %(start)s AND c.cancelled_at < %(end)s ORDER BY c.cancelled_at DESC""")
	result = []
	for r in rows:
		if ctx.accepts(r):
			from rms.rms.doctype.pos_order.pos_order import calculate_order_item_amount
			from rms.snapshots import parse_json_rows

			r["cancelled_value"] = calculate_order_item_amount(
				r.qty, r.selling_price, parse_json_rows(r.modifiers)
			)
			result.append(dict(r))
	return [
		col("cancelled_at", "Cancelled At", "Datetime", width=170),
		col("order_name", "Order", "Link", "POS Order", 180),
		col("store", "Store", "Link", "Store"),
		col("product", "Selling Product", "Link", "Selling Product", 180),
		col("qty", "Cancelled Quantity", "Float"),
		col("cancelled_value", "Cancelled Item Value"),
		col("is_waste", "Waste", "Check"),
		col("reason", "Reason", "Data", width=200),
		col("comment", "Comment", "Data", width=200),
		col("cancelled_by", "Cancelled By", "Link", "User"),
		col("stock_entry", "Stock Entry", "Link", "Stock Entry"),
	], result


def returns(ctx):
	rows = ctx.query("""SELECT ret.name AS return_name,ret.source_pos_invoice,ret.return_pos_invoice,
	 ret.store,ret.customer,ret.status,ret.refund_total,ret.is_waste,ret.reason,ret.comment,
	 ret.approved_by,ret.approved_at,ret.creation,ret.stock_entry,company.default_currency AS currency,
	 o.restaurant_brand AS brand,o.order_type,
	 ri.item_code,ri.qty,ri.rate,ri.amount,COALESCE(totals.total_amount,0) AS total_amount,COALESCE(totals.total_qty,0) AS total_qty,COALESCE(credit.conversion_rate,original.conversion_rate,1) AS conversion_rate,p.name AS product,p.product_category AS category
	 FROM `tabPOS Return` ret JOIN `tabPOS Return Item` ri ON ri.parent=ret.name
	 LEFT JOIN (SELECT parent,SUM(amount) AS total_amount,SUM(ABS(qty)) AS total_qty FROM `tabPOS Return Item` GROUP BY parent) totals ON totals.parent=ret.name
	 LEFT JOIN `tabPOS Invoice` credit ON credit.name=ret.return_pos_invoice
	 LEFT JOIN `tabPOS Invoice` original ON original.name=ret.source_pos_invoice
	 JOIN `tabPOS Order Item` oi ON oi.name=ri.pos_order_item
	 JOIN `tabPOS Order` o ON o.name=oi.parent
	 JOIN `tabStore` s ON s.name=ret.store JOIN `tabCompany` company ON company.name=s.company
	 LEFT JOIN `tabSelling Product` p ON p.item=ri.item_code
	 WHERE ret.docstatus < 2 AND s.company=%(company)s AND ret.store IN %(stores)s
	 AND COALESCE(ret.approved_at,ret.creation) >= %(start)s
	 AND COALESCE(ret.approved_at,ret.creation) < %(end)s ORDER BY ret.creation DESC""")
	result = [
		dict(r) for r in rows if ctx.accepts(r) and (not ctx.filters.status or r.status == ctx.filters.status)
	]
	# Refund_total belongs to the document, not each returned line.
	for r in result:
		total = flt(r.pop("total_amount", 0))
		total_qty = flt(r.pop("total_qty", 0))
		weight = flt(r["amount"]) / total if total else abs(flt(r["qty"])) / total_qty if total_qty else 0
		r["allocated_refund"] = flt(r.pop("refund_total", 0)) * flt(r["conversion_rate"]) * weight
		r["amount"] = flt(r["amount"]) * flt(r["conversion_rate"])
	return [
		col("return_name", "Return", "Link", "POS Return", 180),
		col("source_pos_invoice", "Original Invoice", "Link", "POS Invoice", 180),
		col("return_pos_invoice", "Credit Note", "Link", "POS Invoice", 180),
		col("status", "Status", "Data"),
		col("approved_at", "Approved At", "Datetime"),
		col("store", "Store", "Link", "Store"),
		col("customer", "Customer", "Link", "Customer"),
		col("product", "Selling Product", "Link", "Selling Product", 170),
		col("qty", "Returned Quantity", "Float"),
		col("amount", "Returned Line Value"),
		col("allocated_refund", "Allocated Refund"),
		col("is_waste", "Waste", "Check"),
		col("approved_by", "Approved By", "Link", "User"),
		col("reason", "Reason", "Data", width=220),
	], result


def printing(ctx):
	rows = ctx.query("""SELECT j.print_device,j.store,j.status,j.attempt_count,j.printed_at,j.queued_at
	 FROM `tabPrint Dispatch Job` j JOIN `tabStore` s ON s.name=j.store
	 WHERE s.company=%(company)s AND j.store IN %(stores)s
	 AND j.queued_at >= %(start)s AND j.queued_at < %(end)s""")
	groups = {}
	for r in rows:
		if ctx.filters.print_device and r.print_device != ctx.filters.print_device:
			continue
		g = groups.setdefault(
			(r.store, r.print_device),
			dict(
				store=r.store,
				print_device=r.print_device,
				jobs=0,
				printed=0,
				submitted=0,
				uncertain=0,
				failed=0,
				attempts=0,
				currency=ctx.currency,
			),
		)
		g["jobs"] += 1
		g["printed"] += int(r.status == "Printed")
		g["submitted"] += int(r.status in ("Submitted", "Sent to printer"))
		g["uncertain"] += int(r.status == "Check printer")
		g["failed"] += int(r.status == "Failed")
		g["attempts"] += cint(r.attempt_count)
	return [
		col("store", "Store", "Link", "Store"),
		col("print_device", "Printer", "Link", "Network Printer Settings", 190),
		col("jobs", "Print Jobs", "Int"),
		col("submitted", "Submitted", "Int"),
		col("printed", "Printed (legacy)", "Int"),
		col("uncertain", "Check Printer", "Int"),
		col("failed", "Failed Jobs", "Int"),
		col("attempts", "Attempts", "Int"),
	], list(groups.values())
