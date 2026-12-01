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

Open **/retail-pos** on the Frappe site and sign in as an RMS cashier. This standalone Preact register uses the cashier’s assigned store, menu, order types and POS profile. Use the shift indicator to enter opening floats or reconcile the till. The price-list control opens order details. F2 searches or scans, F4 selects a customer, F8 holds a draft POS Invoice, and F9 opens checkout.

Press Ctrl+K (Cmd+K on macOS) to find register actions, or Ctrl+Shift+L to open the layout studio. Cashiers can save column layouts, adjust row height and switch between day and night themes. Select a cart line to inspect its item details. Register layouts are saved in the current browser for the signed-in cashier. Custom column values are local annotations for the current tab.

Checkout uses the current POS profile’s payment methods. Only cash can produce change. Split payments can leave an outstanding balance when the cashier explicitly selects an on-account sale. The retail register writes directly to ERPNext POS Invoice. F9 previews payment, and confirming the charge submits the invoice. Held invoices stay editable. Kitchen preparation belongs to the restaurant workflow.

The production bundle is included in the app. To rebuild it after changing the TypeScript or CSS, run the following from the RMS repository with Node.js 22 and npm.

```sh
cd retail_pos
npm ci
npm run build
```

Vite writes the versioned assets and manifest into `rms/public/retail-pos`. Ship those files together. The Frappe page reads the manifest and authenticates API requests with the cashier’s existing session.

### Customer records at the register

Press **F4** to search by customer name or phone. Select a result to use it immediately, or choose **Details** to edit its linked phone numbers, default contact email and addresses. **New customer** opens the same editor. **Save and select** applies the customer to the active cart. If the server quote changes the total, the cashier reviews both amounts before accepting. **Use store default** restores the POS profile’s walk-in customer.

**Customer account** shows the store company’s posted Sales Invoice balances, credit balances and unallocated Payment Entry receipts separately by account currency. Access follows RMS sales-history access and ERPNext document permissions. Enrolled customers also show their loyalty program and current points. The customer and POS profile price lists are shown for reference. The existing RMS selling-product rules still determine line prices.

Customer group and tax ID editing require ERPNext Customer create or write permission. Customer, Contact and Address updates use the existing RMS store authorization and linked-record checks. The editor uses existing DocTypes and requires no schema migration.

### Partial payments, settlement and return credit

On an existing site, run `bench --site YOUR_SITE migrate` after updating RMS. Enable **Allow Partial Payment** on the cashier’s POS Profile, configure its cash or bank payment accounts, and enable the methods that may be used for returns.

- In **F9 Checkout**, choose a named customer, select **Leave a balance on account**, enter the amount received and choose a due date. Enter zero to leave the entire sale on account. RMS posts an individual Sales Invoice so the balance is available before the shift closes. Credit sales use the company currency and ERPNext’s customer credit limit.
- In **Invoices**, choose **Settle invoices** beside an outstanding sale. The same action is available under **F4 → Details → Customer account**. Select a new receipt, an existing advance or a credit note and enter the amount to apply to each invoice. Excess money from a new receipt remains available as an advance. Typing a payment reference has no effect on allocations.
- In **Invoices → Return invoice**, select the original lines and quantities or choose **Return all remaining items**. The preview shows how much reduces the unpaid balance and how much can be refunded to eligible methods. Choose **Issue customer credit** to leave the remainder as a reusable ERPNext credit note. Only money received or refunded affects the till.

Later collections require ERPNext Payment Entry create and submit permissions. Applying an advance or credit note requires Payment Reconciliation write permission. The cashier also needs an open session, checkout access and read access to the customer and selected accounting documents. Existing return approval rules apply.
