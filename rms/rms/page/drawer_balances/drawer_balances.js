frappe.pages["drawer-balances"].on_page_load = (wrapper) => {
  wrapper.drawerBalances = new RMSDrawerBalances(wrapper);
};
frappe.pages["drawer-balances"].on_page_show = (wrapper) =>
  wrapper.drawerBalances?.start();
frappe.pages["drawer-balances"].on_page_hide = (wrapper) =>
  wrapper.drawerBalances?.stop();

class RMSDrawerBalances {
  constructor(wrapper) {
    this.interval = 15000;
    this.store = "";
    this.page = frappe.ui.make_app_page({
      parent: wrapper,
      title: __("Drawer Balances"),
      single_column: true,
    });
    this.page.set_secondary_action(__("Refresh"), () => this.load(), "refresh");
    this.page.main.addClass("rms-drawers").html(`
      <div class="rms-drawers-alert" role="alert" hidden></div>
      <div class="rms-drawers-top">
        <div class="rms-drawers-totals"></div>
        <div class="rms-drawers-tools">
          <select class="form-control" aria-label="${__("Store")}" hidden></select>
          <span class="rms-drawers-updated" role="status">${__("Loading…")}</span>
        </div>
      </div>
      <div class="rms-drawers-stores"></div>
      <p class="rms-drawers-note" hidden>${__("Cash moved to the main safe or collected from customers during an open shift is not counted here. The drawer is corrected when the shift closes. The main safe is not.")}</p>`);
    this.page.main.on("change", "select", (event) => {
      this.store = event.target.value;
      this.render();
    });
    document.addEventListener("visibilitychange", () => {
      if (this.active && !document.hidden) this.load();
    });
  }

  start() {
    this.active = true;
    this.load();
  }

  stop() {
    this.active = false;
    clearTimeout(this.timer);
  }

  async load() {
    clearTimeout(this.timer);
    const ticket = (this.ticket = (this.ticket || 0) + 1);
    try {
      const response = await fetch(
        "/api/method/rms.api.drawer_balances.get_balances",
        { headers: { Accept: "application/json" } }
      );
      if (ticket !== this.ticket) return;
      if (!response.ok) throw response;
      this.data = (await response.json()).message;
      if (ticket !== this.ticket) return;
      this.alert("");
      this.render();
    } catch (error) {
      if (ticket !== this.ticket) return;
      this.alert(
        [401, 403].includes(error?.status)
          ? __("You do not have permission to view drawer balances. Sign in again or ask a manager.")
          : this.data
            ? __("Could not refresh. These balances may be out of date.")
            : __("Could not load drawer balances. Trying again.")
      );
    }
    if (this.active && !document.hidden)
      this.timer = setTimeout(() => this.load(), this.interval);
  }

  alert(text) {
    this.page.main.find(".rms-drawers-alert").text(text).prop("hidden", !text);
    this.page.main.toggleClass("is-stale", !!text);
  }

  esc(value) {
    return frappe.utils.escape_html(String(value ?? ""));
  }

  money(value, currency) {
    return `<bdi>${this.esc(format_number(value, null, 2))} <small>${this.esc(currency)}</small></bdi>`;
  }

  time(value) {
    return `<bdi>${this.esc(frappe.datetime.str_to_user(String(value).split(".")[0]))}</bdi>`;
  }

  render() {
    const root = this.page.main;
    const all = this.data.stores;
    if (!all.some((store) => store.name === this.store)) this.store = "";
    const select = root.find("select").prop("hidden", all.length < 2);
    select
      .html(
        `<option value="">${__("All stores")}</option>` +
          all
            .map((s) => `<option value="${this.esc(s.name)}">${this.esc(s.title)}</option>`)
            .join("")
      )
      .val(this.store);
    const stores = all.filter((store) => !this.store || store.name === this.store);
    root
      .find(".rms-drawers-updated")
      .html(`${__("Updated")} ${this.time(this.data.updated_at)}`);
    root.find(".rms-drawers-note").prop("hidden", !this.data.is_master || !stores.length);
    root.find(".rms-drawers-totals").html(this.totals(stores));
    root.find(".rms-drawers-stores").html(
      stores.map((store) => this.section(store)).join("") ||
        `<div class="rms-drawers-empty"><b>${__("No drawers yet")}</b><p>${__("Create a treasury for each cashier drawer, then add the cashier devices to the Store.")}</p><a class="btn btn-default btn-sm" href="/app/treasury">${__("Open Treasuries")}</a></div>`
    );
  }

  totals(stores) {
    const drawers = stores.flatMap((store) => store.drawers);
    const cash = {};
    for (const store of stores)
      cash[store.currency] = (cash[store.currency] || 0) + store.cash;
    const amounts = Object.entries(cash)
      .map(([currency, value]) => this.money(value, currency))
      .join("<br>");
    const open = drawers.filter((drawer) => ["Open", "Closing"].includes(drawer.status));
    return `<div><span>${__("Cash in all drawers")}</span><strong>${amounts || "—"}</strong></div>
      <div><span>${__("Open shifts")}</span><strong>${open.length}</strong></div>`;
  }

  section(store) {
    const link = store.connection;
    const stale = link && !link.current;
    return `<section class="rms-drawers-store">
      <header>
        <div><h3><bdi>${this.esc(store.title)}</bdi></h3>
          ${
            stale
              ? `<p class="is-warning">${
                  link.at
                    ? `${__("The branch is not connected. Balances may be out of date since")} ${this.time(link.at)}`
                    : __("This store is not connected to a branch site.")
                }</p>`
              : ""
          }</div>
        <dl>
          <div><dt>${__("In drawers")}</dt><dd>${this.money(store.cash, store.currency)}</dd></div>
          ${store.safes
            .map(
              (safe) =>
                `<div><dt><a href="/app/treasury/${encodeURIComponent(safe.name)}"><bdi>${this.esc(safe.title)}</bdi></a></dt><dd>${this.money(safe.cash, store.currency)}</dd></div>`
            )
            .join("")}
        </dl>
      </header>
      <div class="rms-drawers-grid">${store.drawers.map((drawer) => this.card(drawer, store.currency)).join("")}</div>
    </section>`;
  }

  card(drawer, currency) {
    const status = {
      Open: __("Shift open"),
      Closing: __("Closing shift"),
      Closed: __("Shift closed"),
      Unused: __("Not used yet"),
    }[drawer.status];
    const live = ["Open", "Closing"].includes(drawer.status);
    const row = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
    const title = drawer.name
      ? `<a href="/app/treasury/${encodeURIComponent(drawer.name)}"><bdi>${this.esc(drawer.title)}</bdi></a>`
      : __("Shift without a drawer");
    const rows = [];
    if (drawer.cashier)
      rows.push(row(live ? __("Cashier") : __("Last cashier"), `<bdi>${this.esc(drawer.cashier)}</bdi>`));
    if (drawer.since)
      rows.push(row(live ? __("Opened At") : __("Closed At"), this.time(drawer.since)));
    if (live) {
      rows.push(row(__("Opening cash"), this.money(drawer.opening, currency)));
      rows.push(row(__("Cash movement"), this.money(drawer.movement, currency)));
    }
    for (const other of drawer.other)
      rows.push(row(`<bdi>${this.esc(__(other.method))}</bdi>`, this.money(other.amount, currency)));
    return `<article class="rms-drawer is-${drawer.status.toLowerCase()}">
      <div class="rms-drawer-head"><h4>${title}</h4><span class="rms-drawer-status">${status}</span></div>
      <strong class="rms-drawer-cash">${this.money(drawer.cash, currency)}</strong>
      ${rows.length ? `<dl>${rows.join("")}</dl>` : ""}
      ${drawer.session ? `<a class="rms-drawer-link" href="/app/cashier-session/${encodeURIComponent(drawer.session)}">${live ? __("Current shift details") : __("Last shift details")}</a>` : ""}
    </article>`;
  }
}
