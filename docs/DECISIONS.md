# Decisions

## 2026-12-23 — Fill register Item details without the price lookup

ERPNext's item lookup can create an Item Price from a contextual register rate, so register saves keep it switched off. RMS copies the Item group and brand, and the barcode under ERPNext's one-barcode rule, directly from the Item. A future field that depends on that lookup needs the same explicit treatment.

## 2026-12-23 — Attaching a file does not re-save its document

Arab Streaming 0.2.24 removed the File hook that saved the parent document. The save published no event and made the open form's next save fail as outdated.

Consequence: an attachment field streams when its document is saved.
