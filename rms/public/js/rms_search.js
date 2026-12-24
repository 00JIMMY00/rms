/* One search window for records, lists, reports, workspaces and actions.
   Results come from Frappe's own search helpers, so the user's permissions decide what appears. */
(() => {
  const TABS = [
    ["all", "All"],
    ["documents", "Documents"],
    ["lists", "Lists"],
    ["reports", "Reports"],
    ["workspace", "Workspace"],
    ["actions", "Actions"],
  ];
  // Offered before anything is typed; anything the user cannot open or create is left out.
  const COMMON = [
    "Selling Product",
    "Item",
    "Customer",
    "Supplier",
    "Sales Invoice",
    "Purchase Invoice",
    "Purchase Order",
    "Stock Entry",
    "Payment Entry",
    "Journal Entry",
    "Store",
    "POS User",
    "Treasury",
    "Warehouse",
  ];
  // Records whose code says little, with the field that names them. They are also matched by
  // part of that name, because the search index only knows whole words.
  const NAMED = {
    Item: "item_name",
    "Selling Product": "title",
    Customer: "customer_name",
    Supplier: "supplier_name",
  };
  const icon = (paths) =>
    `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  const icons = {
    recents: icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    documents: icon(
      '<path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M14 3v5h5M9 13h6m-6 4h6"/>'
    ),
    lists: icon('<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>'),
    reports: icon('<path d="M4 3v18h17M8 16v-4m5 4V7m5 9v-6"/>'),
    workspace: icon(
      '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>'
    ),
    actions: icon('<path d="M12 5v14M5 12h14"/>'),
    search: icon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>'),
    close: icon('<path d="m6 6 12 12M6 18 18 6"/>'),
  };
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const plain = (value) => String(value ?? "").replace(/<[^>]*>/g, "");
  const routeKey = (route) => (Array.isArray(route) ? route.join("/") : String(route));

  class RMSSearch {
    constructor() {
      this.tab = "all";
      this.query = "";
      this.documents = [];
      this.titles = new Map();
      this.sequence = 0;
      this.items = [];
      this.active = 0;
    }

    /* ---------- results ---------- */

    recents() {
      const seen = new Set();
      return frappe.search.utils
        .get_recent_pages("")
        .filter((option) => {
          const key = routeKey(option.route);
          return !seen.has(key) && seen.add(key);
        })
        .map((option) => {
          const [view, doctype, name] = option.route;
          if (view !== "Form" || !name || name === doctype)
            return { label: plain(option.value), route: option.route, icon: "recents" };
          const title = this.titles.get(`${doctype}/${name}`) || frappe.utils.get_link_title?.(doctype, name);
          return {
            label: title || name,
            hint: title && title !== name ? `${__(doctype)} · ${name}` : __(doctype),
            route: option.route,
            icon: "recents",
            record: true,
          };
        });
    }

    async loadRecentTitles() {
      const missing = {};
      for (const { route } of frappe.search.utils.get_recent_pages("")) {
        const [view, doctype, name] = route;
        if (view !== "Form" || !NAMED[doctype] || !name || this.titles.has(`${doctype}/${name}`)) continue;
        if (frappe.boot.user.can_read.includes(doctype)) (missing[doctype] ||= []).push(name);
      }
      const loaded = await Promise.allSettled(
        Object.entries(missing).map(([doctype, names]) =>
          this.records(doctype, { filters: { name: ["in", names] }, limit: names.length })
        )
      );
      if (loaded.some((call) => call.value?.length) && !this.query) this.render();
    }

    async records(doctype, { limit, ...conditions }) {
      const field = NAMED[doctype];
      const rows = await frappe.xcall("frappe.client.get_list", {
        doctype,
        fields: ["name", field],
        limit_page_length: limit,
        ...conditions,
      });
      rows.forEach((row) => this.titles.set(`${doctype}/${row.name}`, row[field]));
      return rows.map((row) => ({ name: row.name, title: row[field] }));
    }

    // Frappe also matches scattered letters; use those only when no name contains the words.
    closest(items, query) {
      const words = query.toLocaleLowerCase().split(" ");
      const exact = items.filter((item) => {
        const text = `${item.label} ${routeKey(item.route || "")}`.toLocaleLowerCase();
        return words.every((word) => text.includes(word));
      });
      return exact.length ? exact : items;
    }

    lists(query) {
      if (!query)
        return COMMON.filter((name) => frappe.boot.user.can_read.includes(name)).map((name) => ({
          label: __(name),
          route: ["List", name],
        }));
      const utils = frappe.search.utils;
      return [...utils.get_search_in_list(query), ...utils.get_doctypes(query), ...utils.get_pages(query)]
        // "New …" belongs to Actions; the plain report view of every list only repeats the list.
        .filter((option) => !["New", "Report"].includes(option.type))
        .sort((a, b) => b.index - a.index)
        .map((option) => ({
          label: option.type === "List" ? __(option.match) : plain(option.value),
          route: option.route,
          options: option.route_options,
        }));
    }

    reports(query) {
      const reports = frappe.boot.user.all_reports || {};
      if (!query)
        return Object.keys(reports)
          .sort()
          .slice(0, 30)
          .map((name) => ({
            label: __(name),
            hint: __(reports[name].ref_doctype || ""),
            route:
              reports[name].report_type === "Report Builder"
                ? ["List", reports[name].ref_doctype, "Report", name]
                : ["query-report", name],
          }));
      return frappe.search.utils
        .get_reports(query)
        .sort((a, b) => b.index - a.index)
        .map((option) => {
          const name = option.route.at(-1);
          return { label: __(name), hint: __(reports[name]?.ref_doctype || ""), route: option.route };
        });
    }

    workspaces(query) {
      const shell = window.rmsManagementUI;
      if (!shell) return [];
      const text = query.toLocaleLowerCase();
      return shell
        .getWorkspaces()
        .filter((page) => `${shell.label(page)} ${page.name}`.toLocaleLowerCase().includes(text))
        .map((page) => ({ label: shell.label(page), route: [shell.workspacePath(page)] }));
    }

    actions(query) {
      const create = (doctype) => ({
        label: __("New {0}", [__(doctype)]),
        run: () => frappe.new_doc(doctype, true),
      });
      const can = frappe.boot.user.can_create;
      if (!query) {
        const current = window.cur_frm?.doctype || window.cur_list?.doctype;
        const names = [current, ...COMMON].filter((name) => can.includes(name));
        return [...new Set(names)].map(create);
      }
      const utils = frappe.search.utils;
      const matches = [...utils.get_creatables(query), ...utils.get_doctypes(query)]
        .filter((option) => option.type === "New")
        .sort((a, b) => b.index - a.index)
        .map((option) => option.match);
      return [
        ...[...new Set(matches)].map(create),
        ...utils.get_executables(query).map((option) => ({
          label: plain(option.match),
          run: option.onclick,
        })),
      ];
    }

    async searchDocuments(query) {
      const sequence = ++this.sequence;
      this.documents = [];
      this.loading = query.length > 1;
      if (!this.loading) return;
      const readable = Object.keys(NAMED).filter((name) => frappe.boot.user.can_read.includes(name));
      const calls = [
        frappe.xcall("frappe.utils.global_search.search", { text: query, limit: 30 }),
        ...readable.map((doctype) =>
          this.records(doctype, {
            or_filters: { name: ["like", `%${query}%`], [NAMED[doctype]]: ["like", `%${query}%`] },
            order_by: "modified desc",
            limit: 6,
          })
        ),
      ];
      const [indexed, ...partial] = (await Promise.allSettled(calls)).map((call) => call.value || []);
      if (sequence !== this.sequence) return;
      const found = new Map();
      const add = (doctype, name, title) => {
        const key = `${doctype}/${name}`;
        if (found.has(key)) return;
        found.set(key, {
          label: title || name,
          hint: title && title !== name ? `${__(doctype)} · ${name}` : __(doctype),
          route: ["Form", doctype, name],
        });
      };
      readable.forEach((doctype, index) =>
        partial[index].forEach((row) => add(doctype, row.name, row.title))
      );
      for (const row of indexed) {
        // Indexed text reads "Field : value ||| Field : value"; show the record's own title.
        const title = String(row.content || "").match(
          /(?:^|\|\|\| )(?:Item|Customer|Supplier|Employee|Account|Warehouse|Party|Lead|Project) Name : (.*?)(?: \|\|\||$)/
        )?.[1];
        add(row.doctype, row.name, title);
      }
      this.documents = [...found.values()];
      this.loading = false;
      this.render();
    }

    groups() {
      const { query, tab } = this;
      const all = tab === "all";
      const wanted = (name) => all || tab === name;
      const groups = [];
      const push = (name, title, items, short) => {
        if (items.length) groups.push({ name, title, items: items.slice(0, all ? short : 40) });
      };
      if (!query && (all || tab === "documents")) {
        const recents = this.recents();
        push("recents", "Recents", all ? recents : recents.filter((item) => item.record), 7);
      }
      if (wanted("documents")) push("documents", "Documents", this.documents, 8);
      if (wanted("lists") && !(all && !query)) push("lists", "Lists", this.closest(this.lists(query), query), 5);
      if (wanted("reports") && !(all && !query)) push("reports", "Reports", this.closest(this.reports(query), query), 5);
      if (wanted("workspace")) push("workspace", "Workspace", this.workspaces(query), 6);
      if (wanted("actions")) push("actions", "Actions", this.closest(this.actions(query), query), 5);
      return groups;
    }

    /* ---------- window ---------- */

    build() {
      const dialog = node("dialog", "rms-search");
      dialog.setAttribute("aria-label", __("Search"));
      const head = node("div", "rms-search-head");
      head.innerHTML = icons.search;
      this.input = node("input");
      this.input.type = "text";
      this.input.autocomplete = "off";
      this.input.spellcheck = false;
      this.input.placeholder = __("Search or jump to…");
      this.input.setAttribute("role", "combobox");
      this.input.setAttribute("aria-label", __("Search or jump to…"));
      this.input.setAttribute("aria-expanded", "true");
      this.input.setAttribute("aria-controls", "rms-search-results");
      const close = node("button", "rms-search-close");
      close.type = "button";
      close.innerHTML = icons.close;
      close.setAttribute("aria-label", __("Close"));
      close.addEventListener("click", () => this.close());
      head.append(this.input, close);

      this.tabs = node("div", "rms-search-tabs");
      this.tabs.setAttribute("role", "tablist");
      for (const [name, label] of TABS) {
        const button = node("button", "", __(label));
        button.type = "button";
        button.dataset.tab = name;
        button.setAttribute("role", "tab");
        button.addEventListener("click", () => this.setTab(name));
        this.tabs.append(button);
      }
      this.list = node("div", "rms-search-results");
      this.list.id = "rms-search-results";
      this.list.setAttribute("role", "listbox");
      this.list.setAttribute("aria-label", __("Search"));

      const foot = node("div", "rms-search-foot");
      for (const [label, ...keys] of [
        ["Close", "Esc"],
        ["Switch tab", "Alt", "←", "→"],
        ["Select", "↑", "↓"],
        ["Open", "↵"],
      ]) {
        const hint = node("span", "", __(label));
        keys.forEach((key) => hint.append(node("kbd", "", key)));
        foot.append(hint);
      }
      dialog.append(head, this.tabs, this.list, foot);

      let wait;
      this.input.addEventListener("input", () => {
        this.query = this.input.value.trim().replace(/\s+/g, " ");
        this.active = 0;
        this.documents = [];
        this.loading = this.query.length > 1;
        this.sequence++;
        this.render();
        clearTimeout(wait);
        wait = setTimeout(() => this.searchDocuments(this.query), 180);
      });
      dialog.addEventListener("keydown", (event) => this.handleKey(event));
      // A click on the backdrop lands on the dialog itself.
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) this.close();
      });
      document.body.append(dialog);
      this.dialog = dialog;
    }

    open(tab = "all") {
      if (!frappe.boot?.user || !frappe.search?.utils) return;
      if (!this.dialog?.isConnected) this.build();
      this.query = this.input.value = "";
      this.documents = [];
      this.loading = false;
      this.sequence++;
      if (!this.dialog.open) this.dialog.showModal();
      this.setTab(tab);
      this.input.focus();
      this.loadRecentTitles();
    }

    close() {
      this.sequence++;
      if (this.dialog?.open) this.dialog.close();
    }

    setTab(tab) {
      this.tab = tab;
      this.active = 0;
      for (const button of this.tabs.children) {
        const selected = button.dataset.tab === tab;
        button.setAttribute("aria-selected", String(selected));
        button.tabIndex = selected ? 0 : -1;
        if (selected) button.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      this.render();
      this.input.focus();
    }

    render() {
      if (!this.dialog?.open) return;
      this.items = [];
      const fragment = document.createDocumentFragment();
      for (const group of this.groups()) {
        const section = node("section");
        section.setAttribute("role", "group");
        section.setAttribute("aria-label", __(group.title));
        section.append(node("h3", "", __(group.title)));
        for (const item of group.items) {
          const index = this.items.push(item) - 1;
          const row = node("div", "rms-search-row");
          row.id = `rms-search-row-${index}`;
          row.setAttribute("role", "option");
          row.innerHTML = icons[item.icon || group.name];
          row.append(node("span", "rms-search-label", item.label));
          if (item.hint) row.append(node("small", "", item.hint));
          row.addEventListener("pointermove", () => this.select(index, false));
          row.addEventListener("click", (event) => this.choose(index, event));
          section.append(row);
        }
        fragment.append(section);
      }
      if (this.loading && this.items.length && ["all", "documents"].includes(this.tab))
        fragment.prepend(node("p", "rms-search-wait", __("Searching…")));
      if (!this.items.length)
        fragment.append(
          node(
            "p",
            "rms-search-empty",
            this.loading ? __("Searching…") : __("No results for {0}", [this.query || "…"])
          )
        );
      this.list.replaceChildren(fragment);
      this.list.setAttribute("aria-busy", String(Boolean(this.loading)));
      this.select(Math.min(this.active, Math.max(0, this.items.length - 1)));
    }

    select(index, scroll = true) {
      this.active = index;
      this.input.removeAttribute("aria-activedescendant");
      for (const row of this.list.querySelectorAll(".rms-search-row")) {
        const selected = row.id === `rms-search-row-${index}`;
        row.setAttribute("aria-selected", String(selected));
        if (!selected) continue;
        this.input.setAttribute("aria-activedescendant", row.id);
        if (scroll) index ? row.scrollIntoView({ block: "nearest" }) : (this.list.scrollTop = 0);
      }
    }

    choose(index, event) {
      const item = this.items[index];
      if (!item) return;
      this.close();
      if (item.run) return item.run();
      if (item.options) frappe.route_options = item.options;
      if (event?.ctrlKey || event?.metaKey) frappe.open_in_new_tab = true;
      return frappe.set_route(item.route);
    }

    handleKey(event) {
      const rtl = document.documentElement.dir === "rtl";
      const count = this.items.length;
      const step = (by) => count && this.select((this.active + by + count) % count);
      if (event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
        const by = (event.key === "ArrowRight") === !rtl ? 1 : -1;
        const names = TABS.map(([name]) => name);
        this.setTab(names[(names.indexOf(this.tab) + by + names.length) % names.length]);
      } else if (event.key === "ArrowDown") step(1);
      else if (event.key === "ArrowUp") step(-1);
      else if (event.key === "Enter" && !event.isComposing && event.target === this.input)
        this.choose(this.active, event);
      else {
        // Typing in this window must not trigger the shortcuts of the page behind it.
        event.stopPropagation();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    }
  }

  window.RMSSearch = new RMSSearch();
  document.addEventListener(
    "keydown",
    (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (!["g", "k"].includes(event.key?.toLowerCase())) return;
      if (!document.body.classList.contains("rms-management")) return;
      // Text editors use Ctrl+K for links, and an open dialog keeps its own keys.
      if (event.target.closest?.(".ql-editor, .ace_editor") || document.querySelector(".modal.show")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.RMSSearch.open();
    },
    true
  );
})();
