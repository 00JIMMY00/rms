# Decisions

## 2026-12-23 — A streamed record is never changed both locally and by its own event

A hook that writes to another streamed record does nothing while a streamed event is being applied, because the sender publishes that record itself. At the source, a write that bypasses the record's save must publish it with `notify_persisted_change`. Arab Streaming rejects the later event when the receiver has already changed its copy, even if only child row names differ.

Consequence: a new cross-record hook needs both halves and a check on two sites.

## 2026-12-23 — Fill register Item details without the price lookup

ERPNext's item lookup can create an Item Price from a contextual register rate, so register saves keep it switched off. RMS copies the Item group and brand, and the barcode under ERPNext's one-barcode rule, directly from the Item. A future field that depends on that lookup needs the same explicit treatment.

## 2026-12-23 — Attaching a file does not re-save its document

Arab Streaming 0.2.24 removed the File hook that saved the parent document. The save published no event and made the open form's next save fail as outdated.

Consequence: an attachment field streams when its document is saved.
