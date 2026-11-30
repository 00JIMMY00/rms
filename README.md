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

Open **/retail-pos** on the Frappe site and sign in as an RMS cashier. This standalone Preact register uses the cashier’s assigned store, menu, order types and POS profile. Use the shift indicator to enter opening floats or reconcile the till. The price-list control opens order details. F2 searches or scans, F4 selects a customer, F8 holds an order, and F9 opens checkout.

Press Ctrl+K (Cmd+K on macOS) to find register actions, or Ctrl+Shift+L to open the layout studio. Cashiers can save column layouts, adjust row height and switch between day and night themes. Select a cart line to inspect its item details. Register layouts are saved in the current browser for the signed-in cashier. Custom column values are local annotations for the current tab.

Checkout uses the current POS profile’s payment methods. Split payments must cover the amount due, and only cash can produce change. RMS controls item prices, stock allocation and the quantities that can be edited after an order goes to preparation.

The production bundle is included in the app. To rebuild it after changing the TypeScript or CSS, run the following from the RMS repository with Node.js 22 and npm.

```sh
cd retail_pos
npm ci
npm run build
```

Vite writes the versioned assets and manifest into `rms/public/retail-pos`. Ship those files together. The Frappe page reads the manifest and authenticates API requests with the cashier’s existing session.
