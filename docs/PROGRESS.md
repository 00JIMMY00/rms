# Progress

## 2026-12-24 — Shift close with stock items

Closing a shift failed on the development Slave with "Valuation Rate … is required" the first time it sold an item that is kept in stock. Slaves now record quantities only and the Master values the sale. The same closing then submitted on the Slave. On the Master its merged invoice posted a cost of goods sold of 20.00 from the Master's own costs, and cash of 3,842.00, equal to the Slave's.

Replayed on the Master in rolled-back transactions with the Slave's cost at zero and at a wrong 999: sales, returns, recipe issues and waste always used the Master's cost. Deployed to both development sites with Arab Streaming 0.2.27, which also clears the conflict that held back this closing's receipts and makes the close faster.

Tests: 67 of 72 modules pass on the development Master. `test_pos_pending_items`, `test_retail_inventory`, `test_expenses`, `test_setup_validation` and `test_workspace` fail the same way without this change.

Remaining: 73 stock Items on the development Master have no cost, 69 of them sellable; selling one holds back that branch until a cost is entered. Merged invoices 00001 to 00003 were rounded by the old code and stay 8.00 short of the drawer in total.

## 2026-12-24 — Shared POS address

On a site whose Stores use drawers, `/retail-pos` and its pages ask the cashier to use the computer's own link. Managers get a link to the Store. Device links are unchanged. Checked in a browser on both development sites, in English and Arabic; an open shift from before drawers can still be closed from a device link.

## 2026-12-24 — Live drawer balances

**Management → Daily operations → Drawer Balances** shows the cash in every drawer and refreshes every 15 seconds. An open shift uses the same expected amounts as shift close; a closed drawer shows what its last shift left. It also lists open shifts that have no drawer, card and other tenders for the shift, and, on the Master, the main safe and any branch that has stopped synchronizing.

Not included: mid-shift transfers to the main safe and customer receipts, because those records do not stream to the Master. The page says so on the Master.

Checked live: a cash sale on the Slave appeared on the Master in 5 seconds and a shift close in 22 seconds, with the main safe updated. Checked in English and Arabic.

The development Slave ran in UTC while the Master uses Africa/Cairo. Its System Settings now use Africa/Cairo. Records made on the Slave before 13:40 on 2026-12-24 keep times two hours early.

## 2026-12-24 — Treasuries and cashier devices

Each cashier drawer and main safe is now a **Treasury** with its own cash account. **Store → POS Configuration** lists the cashier computers, each with a link, a drawer and an optional printer. This replaces POS Printer Links. A shift belongs to the drawer of the link it was opened from, starts from the cash the last shift left, and hands cash to the main safe at close. Count differences post to a short and over account.

Checked on the development Master in a rolled-back transaction: a full shift cycle covering the opening float, change, card and wallet sales, an expense, a mid-shift transfer, a short count, handover, a repeated close and the next cashier; setup rules; and shifts without a drawer. The related test modules give the same four failures as before this change.

Also checked live on the development Slave through the device links: a first shift (500 float, cash with change, mixed cash and card, a 200 expense, a cash refund, a 50 shortage and a handover leaving 500), a second cashier opening at 500, a blocked second device, a blocked busy drawer, and a receipt accepted by the printer queue from each device. The Slave and Master drawer, safe, card and difference balances match. The first shift exposed that the Master ignored the drawer on replicated invoices; this is fixed, and the two test invoices posted before the fix were corrected on the Master.

Remaining:

- On a Slave, a second cashier on the same POS Profile cannot open a shift, because the Slave may not create the automatic profile copy. Give each cashier a POS Profile on the Master.
- On the Slave, a refund of a stock item fails when it has no stock cost there. Item cost does not stream to the Slave.
- Mid-shift transfers and customer receipts (Payment Entry and Retail Settlement) do not stream, so a drawer's ledger on the Master differs after either. Shift-close handover does stream.
- `retail-dev2` on this bench shares the code and needs `migrate`.

## 2026-12-23 — Barcode changes no longer conflict on the Slave

Saving a product's barcodes failed on the Slave: applying the Item event copied the barcodes into the product before the product's own event arrived. That copy is now skipped while an event is applied, and a barcode edit made directly on an Item now publishes the product.

Checked: 71 related tests; on the two development sites, adding and removing barcodes from the product form and from the Item. The failed event was repaired and retried successfully, and all 1,410 products then matched on both sites. Not committed; the changed `selling_product.py` was copied to the development Slave as an uncommitted file (restore it there before the next pull). No production deployment.

## 2026-12-23 — Barcode search on the Selling Product list

Added a Barcode box first in the list filters. It matches the whole barcode, so a short code such as `8` returns only its own product, and the next scan replaces the previous one. Checked in a headless browser on the development Master: scan, repeat scan, unknown code, reload from the URL, return to the list and clear all. Not deployed to the Slave; no production deployment. Remaining: none.

## 2026-12-23 — Item group, brand and barcode on register invoices

Register saves skipped ERPNext's whole item lookup, so invoice rows had no item group, brand or barcode. They are now filled without that lookup. The barcode is filled only for an Item with exactly one, as ERPNext does. 154 related tests passed, against 153 before the new one. Deployed to the development Slave. Remaining: invoices submitted earlier on the Slave keep empty values; the Master copies are unaffected.

## 2026-12-23 — POS top bar, cart clear button and dropdown arrow

Moved held orders from the sidebar to the POS top bar, put Return beside Discount with Note under More, added a red X that clears the cart after confirmation, and drew one inset arrow on POS dropdowns. The type check, fast-checkout and approval browser tests passed against a mocked backend. Deployed to the development Master and Slave; not clicked through on the live sites. Discarding held orders and a stuck Master replay were fixed in Arab Streaming 0.2.25. Remaining: register saves leave item group and barcode empty on Slave invoice rows.

## 2026-12-23 — Product image upload and sidebar photo

Fixed "has been modified after you have opened it" when attaching a product image (Arab Streaming 0.2.24), and made the Selling Product photo fill the form sidebar.

Checked: upload, save and reload through the form on the master; the image streamed to the slave and displays there; attaching a file on either site leaves `modified` unchanged. Deployed to both development sites. No production deployment.

Remaining:

- Change the Administrator and sudo passwords.
