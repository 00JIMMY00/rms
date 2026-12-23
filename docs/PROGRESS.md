# Progress

## 2026-12-23 — Item group, brand and barcode on register invoices

Register saves skipped ERPNext's whole item lookup, so invoice rows had no item group, brand or barcode. They are now filled without that lookup. The barcode is filled only for an Item with exactly one, as ERPNext does. 154 related tests passed, against 153 before the new one. Deployed to the development Slave. Remaining: invoices submitted earlier on the Slave keep empty values; the Master copies are unaffected.

## 2026-12-23 — POS top bar, cart clear button and dropdown arrow

Moved held orders from the sidebar to the POS top bar, put Return beside Discount with Note under More, added a red X that clears the cart after confirmation, and drew one inset arrow on POS dropdowns. The type check, fast-checkout and approval browser tests passed against a mocked backend. Deployed to the development Master and Slave; not clicked through on the live sites. Discarding held orders and a stuck Master replay were fixed in Arab Streaming 0.2.25. Remaining: register saves leave item group and barcode empty on Slave invoice rows.

## 2026-12-23 — Product image upload and sidebar photo

Fixed "has been modified after you have opened it" when attaching a product image (Arab Streaming 0.2.24), and made the Selling Product photo fill the form sidebar.

Checked: upload, save and reload through the form on the master; the image streamed to the slave and displays there; attaching a file on either site leaves `modified` unchanged. Deployed to both development sites. No production deployment.

Remaining:

- Change the Administrator and sudo passwords.
