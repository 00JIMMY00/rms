# Progress

## 2026-12-24 — Restaurant features removed

RMS no longer has table service, reservations, a kitchen display, kitchen tickets, preparation areas or guest checks. Removed: the Table Management and Kitchen Display pages; the old Point of Sale page in Desk, which now opens the register; ten record types; four reports and one chart; the Kitchen Operator role; the kitchen, table and void permissions on POS User; the restaurant demo setup and menu pictures; and reservation deposits in the register's Payments screen. Order Type, its report, recipes, sizes, modifiers, returns, waste and held carts stay. [remove_restaurant_records.py](../rms/migrations/remove_restaurant_records.py) cleans each site's pages, reports, workspaces and streaming rules during migration. Old database tables are left in place.

Checked on the development Master, which was backed up and migrated. The backend suite has only failures that existed before the change. Rolled-back transactions covered sales, drawer money, a return with and without an invoice, and closing shifts. In a headless browser the main Desk pages and the register opened without errors, and paying an expense and a drawer deposit worked with sample data. `retail_fast_checkout_browser.py` fails with and without this change, because it looks for a "Quick actions" button that only phones show.

Deployed to the development Slave the same day as commit `e42d233`, after a database backup, and migrated without errors. The print and checkout workers were restarted too: they run as separate user services, so restarting Supervisor does not reload them. Checked there: Desk pages and the register through a cashier link opened without errors, a rolled-back sale completed, and product and POS User changes arrived from the Master. The open shift was left open. `retail-dev2` was not migrated.

The first change to the Administrator POS User stopped as a synchronization conflict. That user had removed permissions switched on, so the stored fingerprint no longer matched. Setting its Roles Summary on the Slave to the Master's previous value, which matched the event's own fingerprint, let the normal retry succeed. All other products, stores, categories and POS Users matched on both sites.

Remaining: the sales reports still read only POS Order, so retail invoices do not appear in them. Three older reports (Cashier Session Reconciliation, POS Sales Summary and Product Sales Summary) do not open, because their folder names do not match their report names.

## 2026-12-24 — One menu, one header and one search window

The desk frame is reorganised:

- **Menu:** full height, with Search and New at the top. The module filter is gone; the Workspace tab of the search window replaces it.
- **Header:** one 52px bar with the location and global tools, then the page title and its actions. The title bar stays in view while scrolling, so Save is always reachable.
- **Search window** (`rms_search.js`): opens with Ctrl/⌘ K or G. Tabs for documents, lists, reports, workspaces and actions, with full keyboard control. Items, products, customers and suppliers are found by part of their name and shown by name. It uses Frappe's own permission-checked calls. The Frappe search box in the header is hidden.
- **Forms:** white and flat, with rounded tabs that stay in view (the open tab in lime), sections divided by a line, switches in rows level with the fields, and "Required" in words. Tables and dialogs keep small checkboxes; tables keep the asterisk.
- **Side panel** (`rms_form_layout.js`): each user's choice to hide it is remembered in that browser.

This replaces the section cards described in the two entries below. The new frame rules are in `rms_shell.css`, loaded after the older desk styles.

Checked on the development Master in a headless browser: search, keyboard, New, panel memory, scrolling, 20 forms, a list, a tree, a report and settings at 1500px, forms at 390px and 900px, right-to-left layout and dark colours. No page errors. The Arabic wording was not checked on screen in a full Arabic session. `node rms/public/js/test_*.js` passes, including the new `test_rms_search.js`.

Remaining: the Slave needs this code.

## 2026-12-24 — The form layout covers the whole system

Every form now uses the layout described below, including ERPNext and Frappe forms such as Item, Sales Invoice, Company and System Settings: tabs in a bar, each titled section as a card, and dashboard sections such as Connections in the same cards. `rms_form_experience.js` tags each form when it loads, so new DocTypes get it without a list. An untitled section continues the card above it, unless that card is collapsed. Fields and tabs of ERPNext and Frappe forms are not moved.

Checked on the development Master in a headless browser on 23 forms across stock, sales, purchasing, accounting, assets, CRM, projects, HR and settings, with Item, Sales Invoice and Company also at 390px and Item and Sales Invoice right-to-left. No page errors and no sideways overflow.

Remaining: the Slave needs this code and a migration.

## 2026-12-24 — One layout for every RMS form

The numbered steps are gone from all RMS forms. Every section of a form is visible under its own heading, and large forms use a few Frappe tabs. **Store** has Store, Selling and POS Configuration; it had eight steps and a tab bar together. **Selling Product** has Product, Sizes and Prices, Recipe and Modifiers, and Stores and Printing. The guide is a single line, the "required fields complete" badge shows only when something is missing, and the card around the cards is removed. Only the layout changed; no field was added, removed or renamed. A patch places the Store's additional invoice fields in the Selling tab, because they had no position and opened a tab of their own.

The code that hid all sections but one is deleted from [rms_form_experience.js](../rms/public/js/rms_form_experience.js), with the `tabbed` list described below. A test keeps the large forms to four tabs at most, with no section outside a tab.

Checked on the development Master in a headless browser: Store, Selling Product, POS User, Treasury, Product Category, Cashier Session and Shift Expense, right-to-left, and a new Store at 390px wide. POS Order, Print Dispatch Job and Modifier Group have no records here and were not opened.

Remaining: the Slave needs this code and a migration.

## 2026-12-24 — POS User permissions in one tab

The nine steps of the POS User form are now three tabs: **User and Stores**, **Permissions** and **PIN and Approval Password**. Permissions holds every rule for the user in eight sections: selling, invoices, discounts, returns, purchasing, orders and tables, kitchen, and limits. Only the layout changed; no field was added, removed or renamed. The form uses Frappe's own tabs, through `tabbed` in [rms_form_experience.js](../rms/public/js/rms_form_experience.js); other RMS forms keep their steps.

Checked on the development Master in a headless browser, in English and Arabic and at 390px wide. A test fails if a new POS permission is placed outside the tab.

Remaining: the Slave needs this code and a migration.

## 2026-12-24 — Choose whose invoices a POS user sees

Added **View All Cashiers' Invoices** to POS User, under **View Closed Sales History**. When it is on, the user sees every invoice of the Store in the POS; when it is off, only invoices from their own shifts, current and past. It covers the invoice list, opening a receipt and reprinting, on the server. It replaces the fixed rule that managers saw everything and cashiers only their own. A patch turned it on for existing managers, so nobody's access changed. New POS Users start with it off.

Checked on the development Master in a rolled-back transaction with the branch-ownership guard bypassed: a manager, a cashier and Administrator with the option on and off. The unit suite has the same failures with and without this change. Not opened in a browser.

Remaining: the Slave, where selling happens, needs this code and a migration. The return screens still find any invoice of the Store, because a customer may return a sale made by another cashier.

## 2026-12-24 — One grid for the register

The cart table or product tiles, the ticket and the top bar now share one 8px gutter, one corner radius and one ticket width, so the search ends where the cart does. The second "Ready to scan" message in Scan mode is gone.

Checked on the development Slave in a headless browser at 1917, 1366, 1024 and 390px wide: edges align and nothing overflows sideways. Arabic and the night theme were not checked.

## 2026-12-24 — Document type codes follow ERPNext

The readable IDs now use the codes of ERPNext's own series: `PSINV` for POS Invoice, `OPE` and `CLO` for POS Opening and Closing Entry, and `RP` for Reservation Payment. No document had been created with the earlier codes. The development Store's abbreviation is `WE113`.

## 2026-12-24 — Invoice list, returns on the register, payment corrections

The register's invoice list shows only the running number of each ID and a red return arrow. The arrow now opens the register in return mode with the sale's remaining items; the cashier removes what the customer keeps and confirms reason and refund in one dialog. While returning, the ticket's clear-cart X is replaced by **Exit return**. The mode of payment of a sale can be changed from the list while the shift that sold it is open ([tender_change.py](../rms/tender_change.py)).

Checked on the development Slave in a headless browser: the list, a change from Cash to Credit Card that reached the Master with the card account, return mode and Exit return. Refusals for a closed shift and an unknown tender, and the shift's expected cash after a change, were checked in rolled-back transactions. Four unit tests pass.

Only these changes were copied to the Slave, which now has uncommitted files. Nothing is committed or deployed to production. A full invoice return of a corrected sale was checked on the Slave in a rolled-back transaction with a temporary reason; the refund went to the new method.

Also on 2026-12-24: the register's product tiles show a picture or initials, price and name, and the stock quantity, with red for out of stock and amber under 20. Checked on the Slave, where every item has no stock.

Remaining: corrections after a shift closes are not supported. No return reason existed on either site; two demo reasons added on the Master were still queued for the Slave when this was written.

## 2026-12-24 — Readable IDs for branch documents

Added a required, unique **Abbreviation** to Store. Every document type a Slave creates and sends to the Master is now named `ABBR-TYPE-DDMMYYYY-####`, POS Order included. See [document_ids.py](../rms/document_ids.py).

Checked on the development Master: migration, the new tests and the naming, display-name, streaming and register tests. All 14 types produced the expected ID with the Slave role simulated in a rolled-back transaction. `test_treasury_cycle` and `test_table_service_cycle` fail the same way without this change.

Deployed to both development sites; no production deployment. On the Slave, all 14 types produced the expected ID in a rolled-back transaction with a temporary abbreviation. Remaining: set each Store's abbreviation on the Master, then make a sale and close a shift on the Slave. A Store without one keeps the old `BR-…` IDs.

## 2026-12-24 — Shift close with stock items

Closing a shift failed on the development Slave with "Valuation Rate … is required" the first time it sold an item that is kept in stock. The Item's Valuation Rate now streams from the Master, and Selling Product and the register's Create item form require it for stock products. Also fixed: a closing that failed once and was retried stopped at the Master, because ERPNext refused to change its stored error text.

Checked on the Slave in rolled-back transactions, with perpetual inventory on: a first sale of an item whose rate had arrived posted a cost of 10.00, and one whose rate had not arrived was refused with the original error. The failed closing's merged invoice posted 20.00 of cost on the Master from its own rates, and cash of 3,842.00, equal to the Slave's. All of the Slave's events have applied. A complete new shift has not been closed since.

Deployed to both development sites with Arab Streaming 0.2.28. The 69 stock products without a rate got a test value of 10. A copy of all 1,415 Items to the Slave finished without failures, and every stock Item's rate is the same on both sites.

Tests: 68 of 73 modules pass on the development Master. `test_pos_pending_items`, `test_retail_inventory`, `test_expenses`, `test_setup_validation` and `test_workspace` fail the same way without these changes.

Remaining: merged invoices 00001 to 00003 were rounded by the old code and stay 8.00 short of the drawer in total.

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
