# Project context

RMS is a restaurant and retail app for ERPNext v15. Features and setup are in [README.md](../README.md), and streaming ownership, POS and printing are in the [operations guide](operations.md).

## Apps

Frappe, ERPNext, [Arab Streaming](https://github.com/00JIMMY00/arab_streaming), RMS. Version limits are in [pyproject.toml](../pyproject.toml).

## Environments

Both hold demo data only, which may be changed or deleted.

| Role | Site | Host | Web processes |
| --- | --- | --- | --- |
| Master | `retail-dev3-master.arab-erp.com` | development machine | `bench start`; gunicorn reloads on Python changes |
| Slave | `retail-dev3-slave.arab-erp.com` | `ssh x1` | Supervisor |

- Selling and POS Invoice creation happen only on the slave.
- **Streaming Rule** records decide what moves in each direction. Defaults are in [streaming_policy.py](../rms/streaming_policy.py).
- Both benches are at `~/frappe-bench`. RMS uses branch `retail-dev3`; Arab Streaming uses `develop`.

## Deploy

1. Commit and push from the master machine.
2. On each host, pull both apps with `git pull --ff-only`.
3. Run `bench --site SITE migrate`, then `bench --site SITE clear-cache`.
4. On the slave, restart the Supervisor `web` and `workers` groups. Non-login SSH needs `$HOME/.local/bin` in `PATH`.

Rebuild Retail POS only after changing `retail_pos/`, using `npx vite build --emptyOutDir false` to keep older tracked assets. All sites on a bench share the built folder.
