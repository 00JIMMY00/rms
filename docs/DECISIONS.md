# Decisions

## 2026-12-24 — RMS is retail only

Restaurant record types, screens and permissions are deleted rather than hidden. POS Order stays because the register uses its pricing code and it holds past orders; nothing creates one any more.

Consequences: both sites must run the same RMS code. Until the Slave is migrated, it rejects changes to **Selling Product** and **POS User** made on the Master, because each lost a child table, and later changes from the Master wait behind them. Sales from the Slave are not affected. Removing a field that held a value also makes a synchronized record look edited on the Slave, so compare both sites after such a migration. The hidden POS Invoice field `rms_guest_payment_breakdown` is no longer installed but must not be deleted from a site: the Master would reject every sale from a Slave that still has it. A site with restaurant data keeps it in the old tables, without screens to open it.

## 2026-12-24 — Invoice visibility is a POS User permission, not a role

**View All Cashiers' Invoices** on POS User decides whether the POS shows every invoice of the Store or only those of the user's own shifts. The POS Manager role no longer implies it, so a manager can be limited and a cashier can be given the full history.

Consequences: a new manager needs the box ticked. It covers the POS only; Desk lists and reports still follow roles. Finding a sale to return is not limited by it.

## 2026-12-24 — A mode of payment can change only before the shift closes

A POS Invoice has no ledger entries until its shift closes, so correcting a tender means rewriting its payment rows and nothing else. ERPNext forbids that after submission; [tender_change.py](../rms/tender_change.py) writes only those columns, on the Slave and again when the Master applies the event, and checks that the amount kept is unchanged. Sales already posted (closed shift, credit, batch or serial items) and sales with a return are refused. A cashier can correct their own open shift and a POS Manager any open shift, without a second approval; each change leaves a comment on the invoice.

Consequences: both sites must run the same RMS code before the Slave uses this, or the Master rejects the update.

## 2026-12-24 — Only the Slave uses readable document IDs

Documents a Slave creates are named `ABBR-TYPE-DDMMYYYY-####`, from the Store abbreviation, the creation date and a daily counter. The Master keeps the `BR-…-WR-…` form for its own documents, so the two sites cannot produce the same ID for one Store.

Consequences: the abbreviation must stay unique per Store. A Slave reinstalled from an empty database on the same day it sold would repeat that day's numbers. A Store that has not received an abbreviation keeps the old form, so selling never stops for it. A new streamed transaction type needs a code in [document_ids.py](../rms/document_ids.py); a test enforces it.

## 2026-12-24 — The Master sends each Item's valuation rate

ERPNext refuses to post the first sale of a stock item without a cost, so a Slave could not close such a shift. **Valuation Rate** now streams with the Item, from the Master to its Slaves. Selling Product asks for it and saves it on its Item, because it creates that Item itself. The Master requires a rate above zero when **Maintain Stock** is on.

This replaced an earlier version of the same day that turned perpetual inventory off on Slaves. Sending the rate is simpler and keeps the Slave's accounts normal. The cost of each item is therefore visible at the branch.

The rate only lets the Slave post. The Master drops any cost sent by a Slave, uses its own, and keeps it when a later event arrives for the same document. A merged invoice keeps the sum of its rounded receipts, checked against the POS Invoices on the Master, so its cash equals the drawer's.

The rate on Selling Product is a copy of the Item's and does not stream itself.

## 2026-12-24 — The shared POS address closes where drawers are set up

`/retail-pos` does not identify a drawer or printer, so it now shows a message instead of the register when every Store the cashier can operate on this site has device drawers. It stays open for cashiers with a Store that has no drawers. A connected Master is unchanged: its register already refuses to sell for a Store that a Slave operates. The page does not list device links to choose from, because picking the wrong one would record cash in another drawer.

## 2026-12-24 — Live drawer balances come from the shift, not the ledger

POS sales reach the ledger only when a shift closes, so a ledger balance is out of date all day. The balance page runs the shift's own reconciliation instead. Main safes have no shifts and use the ledger, on the Master only: a Slave does not hold purchases paid from the safe.

## 2026-12-24 — One cash account per drawer, and shift handover as a Journal Entry

Cash stays in a drawer between shifts, so each drawer has its own cash account and the ledger can prove what is in it. Other payment methods keep the account on their Mode of Payment unless the treasury lists another. ERPNext resets payment and change accounts from the Mode of Payment and POS Profile whenever an invoice is saved or submitted, so both invoice controllers reapply the drawer.

Opening differences and closing handover are Journal Entries because those already stream to the Master. Payment Entries do not.

Consequence: code that moves register money must pass the shift to `_get_expense_payment_account` or `invoice_account`. This also stops sales from a computer other than the one the shift was opened on.

## 2026-12-23 — A streamed record is never changed both locally and by its own event

A hook that writes to another streamed record does nothing while a streamed event is being applied, because the sender publishes that record itself. At the source, a write that bypasses the record's save must publish it with `notify_persisted_change`. Arab Streaming rejects the later event when the receiver has already changed its copy, even if only child row names differ.

Consequence: a new cross-record hook needs both halves and a check on two sites.

## 2026-12-23 — Fill register Item details without the price lookup

ERPNext's item lookup can create an Item Price from a contextual register rate, so register saves keep it switched off. RMS copies the Item group and brand, and the barcode under ERPNext's one-barcode rule, directly from the Item. A future field that depends on that lookup needs the same explicit treatment.

## 2026-12-23 — Attaching a file does not re-save its document

Arab Streaming 0.2.24 removed the File hook that saved the parent document. The save published no event and made the open form's next save fail as outdated.

Consequence: an attachment field streams when its document is saved.
