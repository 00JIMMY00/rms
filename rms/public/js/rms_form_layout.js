/* Remember whether this user keeps the panel beside a form open. */
(() => {
  const key = () => `rms-form-panel:${frappe.session?.user || ""}`;
  const wide = window.matchMedia("(min-width: 992px)");
  const read = () => {
    try {
      return localStorage.getItem(key());
    } catch (_) {
      return null;
    }
  };
  $(document)
    .on("form-refresh.rms-panel", (_, frm) => {
      if (!wide.matches || !frm?.page?.sidebar || frm.is_new()) return;
      if (read() !== "hidden") return;
      frm.page.sidebar.hide();
      frm.page.update_sidebar_icon?.();
    })
    // Sent by Frappe after it has toggled the panel.
    .on("toggleSidebar.rms-panel", () => {
      if (!wide.matches || frappe.get_route()[0] !== "Form") return;
      const visible = window.cur_frm?.page?.sidebar?.is(":visible");
      try {
        localStorage.setItem(key(), visible ? "open" : "hidden");
      } catch (_) {
        /* The panel still toggles for this visit. */
      }
    });
})();
