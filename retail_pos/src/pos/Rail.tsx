import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon, type IconName } from "../Icon";
import type { ShellProps } from "../Shell";
import "../sidebar.css";
import { useMedia } from "./hooks";
import { Menu, MenuItem } from "./Menu";
import { HeldOrders } from "./Ticket";

type Translate = (en: string, ar: string) => string;
type Link = { id: string; icon: IconName; label: string; current: boolean; disabled?: boolean; open(): void };

function initialsOf(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
}

/** The same sidebar on every screen. Phones get a bottom bar, with the remaining pages under More. */
export function Rail({ p, t, format }: { p: ShellProps; t: Translate; format(n: number): string }) {
  const phone = useMedia("(max-width: 719px)");
  const wide = useMedia("(min-width: 1200px)");
  // Below 1200px the full sidebar floats over the page, so opening it is temporary.
  const [floating, setFloating] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const full = !phone && (wide ? p.preferences.sidebar !== "closed" : floating);
  const night = p.preferences.theme === "night";
  useEffect(() => { setFloating(false); }, [wide, p.page, p.activePurchasingList, p.purchasingOverview]);
  useEffect(() => {
    if (!floating) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setFloating(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [floating]);

  const sell: Link = { id: "pos", icon: "store", label: t("Sell", "البيع"), current: p.page === "pos", open: () => p.onPage("pos") };
  const money: Link[] = [
    { id: "invoices", icon: "receipt", label: t("Invoices", "الفواتير"), current: p.page === "invoices",
      disabled: p.canViewInvoices === false, open: () => p.onPage("invoices") },
    { id: "payments", icon: "wallet", label: t("Payments", "المدفوعات"), current: p.page === "payments", open: () => p.onPage("payments") },
  ];
  const stock: Link[] = p.canUseDocuments ? [
    { id: "documents", icon: "package", label: t("Purchasing", "المشتريات"), current: !!p.purchasingOverview, open: p.onPurchasingOverview },
    { id: "purchase-invoices", icon: "note", label: t("Purchase invoices", "فواتير الشراء"),
      current: p.activePurchasingList === "invoices", open: () => p.onPurchasingList("invoices") },
    { id: "material-requests", icon: "list", label: t("Material requests", "طلبات المواد"),
      current: p.activePurchasingList === "material-requests", open: () => p.onPurchasingList("material-requests") },
  ] : [];
  const settings: Link = { id: "settings", icon: "settings", label: t("Settings", "الإعدادات"), current: p.page === "settings", open: () => p.onPage("settings") };
  const waiting = p.orders.filter(order => order.name !== p.order).length;

  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  }
  const link = (item: Link) => (
    <button key={item.id} type="button" class="rx-rail-link" disabled={item.disabled} data-page={item.id} title={full || phone ? undefined : item.label}
      aria-current={item.current ? "page" : undefined} onClick={() => { setFloating(false); item.open(); }}>
      <Icon name={item.icon} size={20} /><span>{item.label}</span>
    </button>
  );
  const group = (title: string, content: ComponentChildren) => (
    <div class="rx-rail-group" role="group" aria-label={title}><small aria-hidden="true">{title}</small>{content}</div>
  );
  const held = (
    <Menu className="rx-rail-link" label={`${t("Held orders", "الطلبات المعلقة")} · ${waiting}`} disabled={p.busy} width={300}
      trigger={<><Icon name="hold" size={20} /><span>{t("Held orders", "الطلبات المعلقة")}</span>{waiting > 0 && <b>{waiting}</b>}</>}>
      {close => <HeldOrders p={p} t={t} format={format} onSelect={name => {
        close();
        setFloating(false);
        p.onPage("pos");
        p.onOrder(name);
      }} />}
    </Menu>
  );
  const account = (
    <Menu className="rx-rail-link rx-account" label={t("Account and display", "الحساب والعرض")}
      title={[p.cashier, p.store].filter(Boolean).join(" · ")}
      trigger={<>
        <span class="rx-avatar">{initialsOf(p.cashier) || <Icon name="user" size={16} />}</span>
        <span dir="auto">{phone ? t("More", "المزيد") : p.cashier || t("Account", "الحساب")}</span>
        {full && <Icon name="more" size={18} />}
      </>}>
      {close => <>
        <div class="rx-menu-heading"><b dir="auto">{p.cashier}</b><small dir="auto">{p.store}</small></div>
        {phone && [...stock, settings].map(item => <MenuItem key={item.id} icon={item.icon} label={item.label} current={item.current}
          onSelect={() => { close(); item.open(); }} />)}
        {phone && <MenuItem icon="clock" label={p.shiftActionLabel} disabled={p.busy || p.allowed?.session === false}
          onSelect={() => { close(); p.onAction("session"); }} />}
        <MenuItem icon="user" label={t("Cashier profile", "ملف الكاشير")}
          detail={t("Lock register or switch cashier", "قفل نقطة البيع أو تبديل الكاشير")}
          onSelect={() => { close(); p.onAction("profile"); }} />
        <MenuItem icon={night ? "sun" : "moon"} label={night ? t("Light theme", "المظهر النهاري") : t("Dark theme", "المظهر الليلي")}
          onSelect={() => { close(); p.onPreferences({ ...p.preferences, theme: night ? "day" : "night" }); }} />
        <MenuItem icon="globe" label={t("العربية", "English")} onSelect={() => { close(); p.onLanguage(); }} />
        <MenuItem icon="fullscreen" label={t("Full screen", "ملء الشاشة")} onSelect={() => { close(); void fullscreen(); }} />
        <MenuItem icon="keyboard" label={t("Keyboard shortcuts", "اختصارات لوحة المفاتيح")} hint={p.checkoutShortcuts.help}
          onSelect={() => { close(); p.onAction("help"); }} />
      </>}
    </Menu>
  );
  const problem = fullscreenError && <button class="toast" role="status" onClick={() => setFullscreenError(false)}>
    {t("Full screen is unavailable in this browser", "ملء الشاشة غير متاح في هذا المتصفح")}
  </button>;

  if (phone) return (
    <aside class="rx-rail is-phone">
      <nav aria-label={t("Register navigation", "التنقل في نقطة البيع")}>{[sell, ...money].map(link)}</nav>
      {account}{problem}
    </aside>
  );
  const toggle = full ? t("Show icons only", "إظهار الأيقونات فقط") : t("Show full sidebar", "إظهار القائمة كاملة");
  return <>
    {full && !wide && <div class="rx-rail-scrim" onClick={() => setFloating(false)} />}
    <aside class={"rx-rail" + (full ? " is-full" : "") + (full && !wide ? " is-floating" : "")}>
      <div class="rx-brand">
        <span class="rx-mark" title="Shift POS">
          <svg viewBox="0 0 40 40" aria-hidden="true"><path d="M11 9h24l-5 8H6zm-1 14h24l-5 8H5z" /></svg>
        </span>
        <span class="rx-brand-name"><b>Shift POS</b><small dir="auto">{p.store}</small></span>
        <button type="button" class="rx-rail-toggle" aria-label={toggle} title={toggle} aria-expanded={full}
          onClick={() => wide ? p.onPreferences({ ...p.preferences, sidebar: full ? "closed" : "open" }) : setFloating(!floating)}>
          <Icon name={full ? "sidebarCollapse" : "sidebarExpand"} size={20} />
        </button>
      </div>
      <nav aria-label={t("Register navigation", "التنقل في نقطة البيع")}>
        {group(t("Counter", "الكاشير"), <>{link(sell)}{held}</>)}
        {group(t("Money", "المال"), money.map(link))}
        {stock.length > 0 && group(t("Stock", "المخزون"), stock.map(link))}
      </nav>
      <div class="rx-rail-foot">
        {link(settings)}
        <button type="button" class={"rx-rail-link rx-shift" + (p.shiftOpen ? " is-open" : "")} title={p.shiftActionLabel}
          disabled={p.busy || p.allowed?.session === false} onClick={() => { setFloating(false); p.onAction("session"); }}>
          <Icon name="clock" size={20} /><span>{p.shiftActionLabel}</span><i aria-hidden="true" />
        </button>
        {account}
      </div>
    </aside>
    {problem}
  </>;
}
