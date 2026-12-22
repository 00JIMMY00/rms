# RMS

RMS is the restaurant and retail operations app for ERPNext. It manages store menus, cashier sessions, orders, kitchen tickets, table service and back-office reporting.

## Installation

Use a Bench with the app repositories available in dependency order: Frappe, ERPNext, Arab Streaming, then RMS. The declared ranges are Frappe and ERPNext 15.111.0 through v15 and Arab Streaming 0.2.17 through 0.2.x. Check [pyproject.toml](pyproject.toml) for exact constraints.

On a fresh site, run:

```sh
bench --site YOUR_SITE install-app rms
```

On an existing RMS site missing the streaming dependency, run:

```sh
bench --site YOUR_SITE install-app arab_streaming
```

For first-run pairing, data ownership, POS behavior and the relevant code, see the [RMS operations guide](docs/operations.md).

## Retail register

Open **/retail-pos** on the Frappe site and sign in as an RMS cashier. This standalone Preact register uses the cashier’s assigned store, menu, order types and POS profile. The sidebar is on every screen. Use its icon button to switch between full labels and icons. **Settings** has a search box for finding any option. The shared layout rules are in [Retail POS design rules](docs/operations.md#retail-pos-design-rules). Use the shift button to enter opening floats or reconcile the till. **Browse** shows product tiles beside the ticket. **Scan** shows a wide cart table with configurable columns. Phones always use Browse. To add several units, type the quantity and an asterisk before scanning or searching, for example `3*cola`. The price-list control opens order details. F2 searches or scans, F3 selects a customer, F8 holds a draft POS Invoice, and F9 opens checkout.

The **Exact cash** button on the ticket does the same as F4, or F1 for cashiers without receipt permission. Its label follows the default payment method.

Press **F1** to save a paid invoice or **F4** to save it and print a checkout receipt. F4 queues the current sale and focuses the scanner for the next cart immediately. With a network printer, separate workers send the receipt and save the invoice in parallel. For browser printing, select **Print receipt** to continue checkout through the browser print dialog. Use **Retry sale** to resume a failed checkout without disturbing the active cart, or **Review cart** to reopen it when the active cart is empty. Keep using the same browser tab to resume a queued sale after reloading. Both shortcuts record the full total against the default payment method available in the shift (or its first available profile method). Printing with F4 requires receipt permission. Open **Keyboard shortcuts** from the cashier menu in the POS sidebar, press **?** outside a text field, or go to **Settings → Keyboard shortcuts** to change any listed shortcut, including the alternate search and payment keys. Choices are saved for this cashier in the current browser.

Press Ctrl+K (Cmd+K on macOS) to find register actions, or Ctrl+Shift+L to open the layout studio. Cashiers can save column layouts, adjust row height and switch between light and dark themes. Select a cart line to inspect its item details. Register layouts are saved in the current browser for the signed-in cashier. Custom column values are local annotations for the current tab.

On opening the retail register, the cashier’s item catalog loads into IndexedDB. Barcode and item-code scans update the cart immediately using a local index, including alternate units, scale labels and enabled serial or batch lookup. The register refreshes the catalog in the background and checks prices and stock on the server at checkout. If a payment retry conflicts with a posted sale, the original invoice opens for review. For a background F4 sale, select **View saved invoice** when ready. Shift reconciliation lists checkouts still saving on the server. For a failed checkout, **Retry invoice save** reuses the original receipt. If you collected no payment, you can mark that failed checkout for cancellation when closing the shift.

Retail checkout can sell ordinary stock items with zero or negative warehouse stock, including when the site disables negative stock. Batch and serial tracking still apply. For a new item with no incoming stock history, set its valuation rate before posting the consolidated sales invoice. Checkout uses the current POS profile’s payment methods. Only cash can produce change. Split payments can leave an outstanding balance when the cashier explicitly selects an on-account sale. The retail register writes directly to ERPNext POS Invoice. F9 previews payment, and confirming the charge submits the invoice. Held invoices stay editable. Kitchen preparation belongs to the restaurant workflow.

The production bundle is included in the app. To rebuild it after changing the TypeScript or CSS, run the following from the RMS repository with Node.js 22 and npm.

```sh
cd retail_pos
npm ci
npm run build
```

Vite writes the versioned assets and manifest into `rms/public/retail-pos`. Ship those files together. The Frappe page reads the manifest and authenticates API requests with the cashier’s existing session.

### Customer records at the register

Press **F3** to search by customer name or phone. Select a result to use it immediately, or choose **Details** to edit its linked phone numbers, default contact email and addresses. **New customer** opens the same editor. **Save and select** applies the customer to the active cart. If the server quote changes the total, the cashier reviews both amounts before accepting. **Use store default** restores the POS profile’s walk-in customer.

**Customer account** shows the store company’s posted Sales Invoice balances, credit balances and unallocated Payment Entry receipts separately by account currency. Access follows RMS sales-history access and ERPNext document permissions. Enrolled customers also show their loyalty program and current points. Use **Price list** in the register toolbar to choose the selling price list for the current cart.

Customer group and tax ID editing require ERPNext Customer create or write permission. Customer, Contact and Address updates use the existing RMS store authorization and linked-record checks. The editor uses existing DocTypes and requires no schema migration.

### Partial payments, settlement and return credit

On an existing site, run `bench --site YOUR_SITE migrate` after updating RMS. Enable **Allow Partial Payment** on the cashier’s POS Profile, configure its cash or bank payment accounts, and enable the methods that may be used for returns.

- In **F9 Checkout**, choose a named customer, select **Leave a balance on account**, and enter the amount received. ERPNext calculates the due date automatically. Enter zero to leave the entire sale on account. RMS posts an individual Sales Invoice so the balance is available before the shift closes. Credit sales use the company currency and ERPNext’s customer credit limit.
- In **Invoices**, choose **Settle invoices** beside an outstanding sale. The same action is available under **F3 → Details → Customer account**. Select a new receipt, an existing advance or a credit note and enter the amount to apply to each invoice. Excess money from a new receipt remains available as an advance. Typing a payment reference has no effect on allocations.
- In **Invoices → Return invoice**, select the original lines and quantities or choose **Return all remaining items**. The preview shows how much reduces the unpaid balance and how much can be refunded to eligible methods. Choose **Issue customer credit** to leave the remainder as a reusable ERPNext credit note. Only money received or refunded affects the till.

Later collections require ERPNext Payment Entry create and submit permissions. Applying an advance or credit note requires Payment Reconciliation write permission. The cashier also needs an open session, checkout access and read access to the customer and selected accounting documents. Existing return approval rules apply.

### Purchasing at the register

Open **Purchasing** during a shift to request items or record a supplier invoice. A submitted purchase material request can supply the items for a purchase invoice directly. Enable **Create Retail Material Requests and Purchase Invoices** on the POS User and grant the corresponding ERPNext document permissions.

Enter the invoice date, supplier invoice number and supplier above the cart. Open **Invoices** or **Material requests** in the toolbar to browse documents while keeping the current entry open. Use the column selector to choose which fields to display. Scan a barcode, type the item code or select an item from the purchasing catalog. Check quantities and unit costs, then press **F9** to choose a payment method and enter the amount paid. Add another method to split the payment. **Post purchase** receives stock, posts the invoice and records the supplier payments together. The balance stays outstanding on the invoice. Payment posting requires payout access and ERPNext Payment Entry permissions. The cashier can use eligible methods from the open shift. To restrict a cashier to a subset, select those methods under **POS User → Purchase Payment Methods**. **Save draft** defers posting.

If Buying Settings require a purchase order, enable **Allow Purchase Invoice Creation Without Purchase Order** on suppliers approved for direct invoicing.

### Slave print history

RMS 0.1.1 requires Arab Streaming 0.2.23 or later in the 0.2 series. Master setup and migration load the master-only fixture in `rms/fixtures/master` once. Edit or disable **RMS Print Dispatch Jobs - 7 Days** on the master to change retention. Deleting the template allows a later migration to recreate it.

Each connected slave checks daily for jobs last modified more than seven days ago. Submitted, Print dialog requested, Printed, Cancelled and Ignored jobs expire. Queued, Printing, Failed and Check printer jobs remain available for follow-up. Expired jobs lose local reprint history. Print Dispatch Job stays outside synchronization. POS Invoice expiry requires an explicit template on its Streaming Rule.
