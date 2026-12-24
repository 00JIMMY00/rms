# Decisions

## 2026-12-24 — Only the Master values stock

A Slave never receives Item costs, so ERPNext could not post a cost of goods sold there and refused to close a shift that sold a stock item. Slaves now keep **Enable Perpetual Inventory** off: they record quantities, sales, tax and payments, and no stock value. RMS enforces this whenever a Slave saves a Company, so a Company update from the Master keeps its own setting and cannot switch the Slave back on.

Sending costs to the Slaves was rejected. They would go stale, expose cost prices at the branch, and still fail for an Item without a cost. **Allow Zero Valuation Rate** was rejected because it streams and makes the Master post no cost.

The Master clears any cost sent by a Slave, finds its own, and keeps it when a later event arrives for the same document. A merged invoice keeps the sum of its rounded receipts, checked against the POS Invoices on the Master, so its cash equals the drawer's.

Consequence: an Item needs a cost or a purchase on the Master before a branch sells it. Otherwise the Master rejects the document and that branch's queue waits. Stock value and margin on a Slave mean nothing.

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
