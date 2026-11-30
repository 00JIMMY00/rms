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
