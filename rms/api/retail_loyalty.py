"""Invoice-linked loyalty for direct retail sales, using ERPNext's point lots and accounts."""

from decimal import Decimal, ROUND_HALF_UP

import frappe
from frappe import _
from frappe.utils import add_days, cint, flt, getdate, nowdate

from erpnext.accounts.doctype.loyalty_program.loyalty_program import (
    get_loyalty_program_details_with_points,
)


def cents(value):
    return Decimal(str(value or 0)).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)


def program_for(customer, profile, lock=False, date=None):
    date = getdate(date)
    if not customer or customer == profile.customer:
        return None
    name = frappe.db.get_value("Customer", customer, "loyalty_program", for_update=lock)
    if not name:
        return None
    program = frappe.get_doc("Loyalty Program", name)
    if (
        program.company != profile.company
        or getdate(program.from_date) > date
        or (program.to_date and getdate(program.to_date) < date)
    ):
        return None
    return program


def lots(customer, program, company, lock=False, date=None):
    # Locking reads see balances committed while a concurrent checkout held the customer lock.
    rows = frappe.db.sql(
        """select name, loyalty_points, redeem_against, expiry_date, loyalty_program_tier
		from `tabLoyalty Point Entry` where customer=%s and loyalty_program=%s and company=%s
		and expiry_date >= %s and posting_date <= %s and (loyalty_points <= 0 or posting_date <= %s) order by expiry_date, creation, name"""
        + (" for update" if lock else ""),
        (customer, program, company, nowdate(), nowdate(), date or nowdate()),
        as_dict=True,
    )
    spent = {}
    for row in rows:
        if row.redeem_against:
            spent[row.redeem_against] = (
                spent.get(row.redeem_against, 0) - row.loyalty_points
            )
    return max(0, sum(row.loyalty_points for row in rows)), [
        (row, row.loyalty_points - spent.get(row.name, 0))
        for row in rows
        if row.loyalty_points > 0
    ]


def offer(customer, profile, fx=1, date=None):
    program = program_for(customer, profile, date=date)
    if not program:
        return None
    balance, _lots = lots(customer, program.name, profile.company, date=date)
    return dict(
        program=program.name,
        balance=balance,
        factor=flt(program.conversion_factor),
        exchange_rate=flt(fx or 1),
    )


def configure_sale(invoice, profile, cart, total, checkout):
    program = (
        program_for(invoice.customer, profile, lock=checkout, date=invoice.posting_date) if checkout else None
    )
    raw = cart.get("loyalty_points") or 0
    points = cint(raw)
    if str(raw) != str(points) or points < 0:
        frappe.throw(_("Enter a whole number of loyalty points."))
    invoice.loyalty_program = program.name if program else None
    invoice.loyalty_amount = invoice.loyalty_points = invoice.redeem_loyalty_points = 0
    if not points:
        return cents(0)
    if not program or not program.expense_account or not program.cost_center:
        frappe.throw(
            _(
                "Configure the customer's loyalty program, redemption account and cost center."
            )
        )
    balance, _lots = lots(invoice.customer, program.name, profile.company, lock=True, date=invoice.posting_date)
    base_amount = cents(points * Decimal(str(program.conversion_factor)))
    amount = cents(base_amount / Decimal(str(invoice.conversion_rate or 1)))
    if points > balance or amount <= 0 or amount > cents(total):
        frappe.throw(
            _("The selected points exceed the available balance or invoice value.")
        )
    if (
        str(cart.get("loyalty_program")) != program.name
        or cents(cart.get("loyalty_value")) != amount
    ):
        frappe.throw(_("Loyalty terms changed. Reopen checkout."))
    invoice.redeem_loyalty_points = 1
    invoice.loyalty_points = points
    invoice.loyalty_amount = float(base_amount)
    invoice.loyalty_redemption_account = program.expense_account
    invoice.loyalty_redemption_cost_center = program.cost_center
    return amount


def direct_source(invoice):
    return invoice.return_against if invoice.is_return else invoice.name


def managed(invoice):
    if not invoice.loyalty_program:
        return False
    if invoice.is_return:
        return invoice.return_against and frappe.db.get_value(
            "POS Invoice", invoice.return_against, "rms_retail_key"
        )
    return invoice.get("rms_retail_key")


def return_share(source, total):
    """Allocate both monetary value and indivisible points cumulatively over linked returns."""
    empty = frappe._dict(value=0.0, base=0.0, points=0)
    if not source.get("rms_retail_key") or not source.loyalty_amount:
        return empty
    payable = cents(
        source.rounded_total if source.rounded_total is not None else source.grand_total
    )
    if payable <= 0:
        return empty
    prior, base, points = frappe.db.sql(
        """select sum(abs(coalesce(rounded_total,grand_total))), sum(abs(loyalty_amount)),
		sum(abs(loyalty_points)) from `tabPOS Invoice` where return_against=%s and docstatus=1 and is_return=1""",
        source.name,
    )[0]
    share = min(Decimal(1), (cents(prior) + cents(total)) / payable)
    original = cents(source.loyalty_amount)
    fx = Decimal(str(source.conversion_rate or 1))
    new_base = cents(original * share)
    return frappe._dict(
        base=float(new_base - cents(base)),
        value=float(cents(new_base / fx) - cents(cents(base) / fx)),
        points=int(source.loyalty_points * share) - cint(points),
    )


def configure_return(invoice, source, total):
    if not source.get("rms_retail_key"):
        return
    part = return_share(source, total)
    invoice.loyalty_program = source.loyalty_program
    invoice.loyalty_redemption_account = source.loyalty_redemption_account
    invoice.loyalty_redemption_cost_center = source.loyalty_redemption_cost_center
    invoice.loyalty_points = -part.points
    invoice.loyalty_amount = -part.base
    invoice.redeem_loyalty_points = int(bool(part.base or part.points))


def ledger(invoice, points, expiry, tier, purchase=0, against=None):
    frappe.get_doc(
        dict(
            doctype="Loyalty Point Entry",
            customer=invoice.customer,
            company=invoice.company,
            loyalty_program=invoice.loyalty_program,
            invoice_type="POS Invoice",
            invoice=invoice.name,
            loyalty_points=points,
            expiry_date=expiry,
            loyalty_program_tier=tier,
            purchase_amount=purchase,
            redeem_against=against,
            posting_date=invoice.posting_date,
        )
    ).insert(ignore_permissions=True)


def post(invoice):
    frappe.db.get_value("Customer", invoice.customer, "name", for_update=True)
    if invoice.is_return:
        reverse(invoice)
    else:
        left = invoice.loyalty_points or 0
        if left:
            balance, buckets = lots(
                invoice.customer, invoice.loyalty_program, invoice.company, lock=True, date=invoice.posting_date
            )
            if left > balance:
                frappe.throw(_("The customer's loyalty balance has changed."))
            for bucket, available in buckets:
                take = min(left, max(0, available))
                if take:
                    ledger(
                        invoice,
                        -take,
                        bucket.expiry_date,
                        bucket.loyalty_program_tier,
                        against=bucket.name,
                    )
                    left -= take
                if not left:
                    break
            if left:
                frappe.throw(_("The selected points are no longer available."))
        eligible = max(0, flt(invoice.base_grand_total) - flt(invoice.loyalty_amount))
        details = get_loyalty_program_details_with_points(
            invoice.customer,
            invoice.loyalty_program,
            company=invoice.company,
            include_expired_entry=True,
            current_transaction_amount=eligible,
            expiry_date=invoice.posting_date,
        )
        expiry = (
            add_days(invoice.posting_date, details.expiry_duration)
            if details.expiry_duration
            else "2500-12-31"
        )
        ledger(
            invoice,
            int(eligible / (details.collection_factor or 1)),
            expiry,
            details.tier_name,
            eligible,
        )
    invoice.set_loyalty_program_tier()


def reverse(invoice):
    source = frappe.get_doc("POS Invoice", invoice.return_against, for_update=True)
    original = frappe.get_all(
        "Loyalty Point Entry",
        filters=dict(invoice_type="POS Invoice", invoice=source.name),
        fields=[
            "name",
            "redeem_against",
            "loyalty_points",
            "expiry_date",
            "loyalty_program_tier",
            "purchase_amount",
        ],
        order_by="creation, name",
    )
    previous = frappe.db.sql(
        """select coalesce(sum(abs(coalesce(rounded_total, grand_total))),0), coalesce(sum(abs(loyalty_points)),0)
		from `tabPOS Invoice` where return_against=%s and is_return=1 and docstatus=1 and name!=%s""",
        (source.name, invoice.name),
    )[0]
    total = cents(
        source.rounded_total if source.rounded_total is not None else source.grand_total
    )
    if total <= 0:
        return
    start = min(Decimal(1), cents(previous[0]) / total)
    end = min(
        Decimal(1), (cents(previous[0]) + abs(cents(invoice.rounded_total))) / total
    )
    skip, restore = cint(previous[1]), abs(cint(invoice.loyalty_points))
    for entry in original:
        if entry.redeem_against:
            size = abs(entry.loyalty_points)
            offset = min(skip, size)
            skip -= offset
            part = min(size - offset, restore)
            if part:
                ledger(invoice, part, entry.expiry_date, entry.loyalty_program_tier)
                restore -= part
        else:
            points = int(entry.loyalty_points * end) - int(entry.loyalty_points * start)
            spent = cents(cents(entry.purchase_amount) * end) - cents(
                cents(entry.purchase_amount) * start
            )
            if points or spent:
                ledger(
                    invoice,
                    -points,
                    entry.expiry_date,
                    entry.loyalty_program_tier,
                    -spent,
                    entry.name,
                )
    if restore:
        frappe.throw(_("The original loyalty redemption could not be fully reversed."))


def cancel(invoice):
    frappe.db.get_value("Customer", invoice.customer, "name", for_update=True)
    source = direct_source(invoice)
    filters = {"return_against": source, "docstatus": 1}
    if invoice.is_return:
        filters["creation"] = [">", invoice.creation]
    if frappe.db.exists("POS Invoice", filters):
        frappe.throw(_("Cancel subsequent loyalty returns on this sale first."))
    names = frappe.get_all(
        "Loyalty Point Entry",
        filters=dict(invoice_type="POS Invoice", invoice=invoice.name),
        pluck="name",
    )
    if names and frappe.db.exists(
        "Loyalty Point Entry", {"redeem_against": ["in", names]}
    ):
        frappe.throw(
            _(
                "Points from this invoice were used by another sale. Reverse that sale first."
            )
        )
    frappe.db.delete(
        "Loyalty Point Entry", {"invoice_type": "POS Invoice", "invoice": invoice.name}
    )
    invoice.set_loyalty_program_tier()


def preserve_consolidated_loyalty(invoice, method=None):
    # A partial return can refund a fraction of a point's value before it restores a whole point.
    if not invoice.is_consolidated or not invoice.is_return:
        return
    names = {item.pos_invoice for item in invoice.items if item.pos_invoice}
    if not names:
        return
    rows = frappe.get_all(
        "POS Invoice",
        filters={"name": ["in", list(names)], "redeem_loyalty_points": 1},
        fields=[
            "loyalty_program",
            "loyalty_amount",
            "loyalty_points",
            "loyalty_redemption_account",
            "loyalty_redemption_cost_center",
        ],
    )
    if rows:
        invoice.redeem_loyalty_points = 1
        invoice.loyalty_amount = sum(row.loyalty_amount for row in rows)
        invoice.loyalty_points = sum(row.loyalty_points for row in rows)
        for field in (
            "loyalty_program",
            "loyalty_redemption_account",
            "loyalty_redemption_cost_center",
        ):
            invoice.set(field, rows[0][field])
