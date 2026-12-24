import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Commands, type Command } from "../Commands";
import { DynamicCart } from "../DynamicCart";
import { Icon } from "../Icon";
import { LayoutStudio } from "../LayoutStudio";
import { layoutFor, withLayout } from "../cartLayout";
import type { ShellProduct, ShellProps } from "../Shell";
import { useKeyboardScanner } from "../useKeyboardScanner";
import { useLastAdded, useMedia } from "./hooks";
import { ProductBrowser } from "./ProductBrowser";
import { parseQuery, useProductMatches } from "./search";
import { ClearCart, LastItem, TicketContext, TicketFooter, HeldMenu, TicketHeader, TicketLines } from "./Ticket";

type Translate = (en: string, ar: string) => string;
export type RegisterTool = "commands" | "layout";
const suggestionCount = 8;

export function Register({ p, t, format, tool, onTool }: {
  p: ShellProps;
  t: Translate;
  format(n: number): string;
  tool?: RegisterTool;
  onTool(tool?: RegisterTool): void;
}) {
  const phone = useMedia("(max-width: 719px)");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [selected, setSelected] = useState(0);
  const [ticketOpen, setTicketOpen] = useState(false);
  const [failedLogo, setFailedLogo] = useState<string>();
  const [scanned, setScanned] = useState<{ title: string; times: number }>();
  const search = useRef<HTMLInputElement>(null);
  const logo = p.companyLogo !== failedLogo ? p.companyLogo : undefined;
  // The wide cart table needs room, so phones always browse.
  const scanMode = !phone && !p.preferences.showCatalog;
  const { times, term } = parseQuery(query);
  const matches = useProductMatches(p.products, term);
  const last = useLastAdded(p.lines);
  const suggestions = matches.slice(0, suggestionCount);
  const reachable = scanMode ? suggestions.length : Math.min(matches.length, 96);
  const active = Math.max(0, Math.min(reachable - 1, selected));
  const searching = searchOpen && !!term;
  const numeric = /^\d+$/.test(term);

  const lastReset = useRef(p.scanReset);
  useLayoutEffect(() => {
    if (lastReset.current === p.scanReset || p.busy) return;
    lastReset.current = p.scanReset;
    clearSearch();
    setSearchOpen(false);
    setScanned(undefined);
    setTicketOpen(false);
    search.current?.focus();
  }, [p.scanReset, p.busy]);
  useLayoutEffect(() => {
    clearSearch();
    setSearchOpen(false);
  }, [p.order, p.store]);
  useEffect(() => {
    if (!p.lines.length && !p.returnMode) setTicketOpen(false);
  }, [p.lines.length, p.returnMode]);
  useEffect(() => {
    if (!scanned) return;
    const timer = setTimeout(() => setScanned(undefined), 1800);
    return () => clearTimeout(timer);
  }, [scanned]);
  useLayoutEffect(() => {
    if (searching && scanMode) document.getElementById("rx-option-" + active)?.scrollIntoView({ block: "nearest" });
  }, [active, searching, scanMode]);
  useEffect(() => {
    if (!phone || !ticketOpen || p.dialogOpen || tool) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setTicketOpen(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [phone, ticketOpen, p.dialogOpen, tool]);

  function clearSearch() {
    setQuery("");
    setSelected(0);
  }
  function focusSearch() {
    setTicketOpen(false);
    search.current?.focus();
    search.current?.select();
  }
  function setMode(scan: boolean) {
    if (scan === scanMode) return;
    p.onSelection?.([]);
    p.onPreferences({ ...p.preferences, showCatalog: !scan });
  }
  function add(product: ShellProduct) {
    if (p.busy) return;
    p.onAdd(product, times);
    // Keep a plain search on screen so several matches can be tapped. A quantity applies once.
    if (times > 1 || scanMode) clearSearch();
  }
  function scan(raw: string, fallback?: ShellProduct) {
    const typed = parseQuery(raw);
    if (!typed.term) return;
    const title = p.onScan(typed.term, fallback, typed.times);
    if (title) setScanned({ title, times: typed.times });
  }
  function submit() {
    if (!term || !p.canScan) return;
    // Digits are always treated as a barcode so a partial match cannot add the wrong item.
    scan(query, numeric ? undefined : matches[active]);
    clearSearch();
  }
  function step(event: KeyboardEvent) {
    const grid = document.querySelector(".rx-products.is-grid");
    const columns = scanMode || !grid ? 1 : getComputedStyle(grid).gridTemplateColumns.split(" ").length;
    const rtl = p.lang === "ar" ? -1 : 1;
    const moves: Record<string, number> = { ArrowDown: columns, ArrowUp: -columns };
    // Side arrows edit the text until the cashier has moved into the results.
    if (columns > 1 && selected > 0) Object.assign(moves, { ArrowRight: rtl, ArrowLeft: -rtl });
    const move = moves[event.key];
    if (!move || !term) return;
    event.preventDefault();
    setSearchOpen(true);
    setSelected(Math.max(0, Math.min(reachable - 1, active + move)));
  }
  useKeyboardScanner(search, p.canScan && !p.dialogOpen && !tool, (code, complete) => {
    // A quantity typed before the scan still applies when focus has moved elsewhere.
    const raw = term ? code : query + code;
    setSelected(0);
    setSearchOpen(!complete);
    setQuery(complete ? "" : raw);
    if (complete) scan(raw);
  });

  const layout = layoutFor(p.preferences);
  const night = p.preferences.theme === "night";
  const keys = p.checkoutShortcuts;
  function commandList(): Command[] {
    const allowed = (action: Parameters<ShellProps["onAction"]>[0]) => p.allowed?.[action] !== false;
    const list: Command[] = [];
    const push = (show: unknown, command: Command) => { if (show) list.push(command); };
    push(p.onShowSaleWarnings, { label: t("Review pending sales", "مراجعة عمليات البيع المعلّقة"), icon: "receipt",
      description: t("Show checkout warnings you dismissed", "اعرض تنبيهات الدفع التي أخفيتها"), run: () => p.onShowSaleWarnings?.() });
    push(p.lines.length && allowed("pay"), { label: t("Open checkout", "فتح الدفع"), icon: "creditcard", shortcut: keys.pay,
      description: t("Review totals and collect payment", "مراجعة المبلغ والتحصيل"), run: () => p.onAction("pay") });
    push(allowed("new"), { label: t("New sale", "بيع جديد"), icon: "plus",
      description: t("Start a fresh cart. The current one is held", "افتح سلة جديدة مع تعليق الحالية"), run: () => p.onAction("new") });
    push(p.lines.length && allowed("hold"), { label: t("Hold current order", "تعليق الطلب الحالي"), icon: "hold", shortcut: keys.hold,
      description: t("Save this cart for later", "حفظ الطلب لوقت لاحق"), run: () => p.onAction("hold") });
    push(p.lines.length && allowed("discount"), { label: t("Apply order discount", "خصم الفاتورة"), icon: "percent",
      description: t("Apply a discount to this sale", "تطبيق خصم على البيع"), run: () => p.onAction("discount") });
    push(allowed("customer"), { label: t("Choose customer", "اختيار العميل"), icon: "user", shortcut: keys.customer,
      description: p.customer, run: () => p.onAction("customer") });
    push(allowed("context"), { label: t("Change price list", "تغيير قائمة الأسعار"), icon: "tag",
      description: p.priceList, run: () => p.onAction("context") });
    push(p.allowed?.returnMode, { label: p.returnMode ? t("Exit return", "إنهاء الإرجاع") : t("Return without invoice", "إرجاع بدون فاتورة"),
      icon: "return", description: t("Refund items without a receipt", "رد أصناف بدون إيصال"), run: () => p.onAction("returnMode") });
    push(!phone, { label: scanMode ? t("Switch to Browse", "التبديل إلى التصفح") : t("Switch to Scan", "التبديل إلى المسح"),
      icon: scanMode ? "grid" : "barcode", keywords: "catalog layout كتالوج",
      description: scanMode ? t("Product tiles beside the ticket", "بطاقات الأصناف بجانب الفاتورة") : t("A wide cart table for barcode selling", "جدول سلة واسع للبيع بالباركود"),
      run: () => setMode(!scanMode) });
    push(!phone, { label: t("Customize cart columns", "تخصيص أعمدة السلة"), icon: "columns", shortcut: keys.layout, keywords: "layout row height تخطيط",
      description: t("Choose, resize and save Scan mode columns", "اختر أعمدة وضع المسح واحفظها"), run: () => onTool("layout") });
    push(!phone, { label: layout.locked ? t("Unlock layout", "فتح قفل التخطيط") : t("Lock layout", "قفل التخطيط"), icon: "locked",
      description: t("Keep column positions and widths in place", "تثبيت ترتيب الأعمدة وعرضها"),
      run: () => p.onPreferences(withLayout(p.preferences, { ...layout, locked: !layout.locked })) });
    push(true, { label: night ? t("Light theme", "المظهر النهاري") : t("Dark theme", "المظهر الليلي"), icon: night ? "sun" : "moon",
      keywords: "theme dark light", description: t("Change the register appearance", "تغيير مظهر الكاشير"),
      run: () => p.onPreferences({ ...p.preferences, theme: night ? "day" : "night" }) });
    push(true, { label: t("Keyboard shortcuts", "اختصارات لوحة المفاتيح"), icon: "keyboard", shortcut: keys.help,
      description: t("Edit register shortcuts", "عدّل اختصارات نقطة البيع"), run: () => p.onAction("help") });
    return list;
  }
  function openLayout() {
    setMode(true);
    onTool("layout");
  }
  useEffect(() => {
    // The column editor changes the Scan table, so show the table behind it.
    if (tool === "layout" && !scanMode && !phone) setMode(true);
  }, [tool]);

  const status = p.loadingScanner ? t("Loading products…", "جارٍ تحميل الأصناف…")
    : scanned ? (scanned.times > 1 ? scanned.times + " × " : "") + scanned.title : "";
  const ticket = {
    header: phone && <TicketHeader p={p} t={t} format={format} onClose={() => setTicketOpen(false)} />,
    context: <TicketContext p={p} t={t} phone={phone} />,
    footer: <TicketFooter p={p} t={t} format={format} />,
  };
  const units = Number(p.lines.reduce((sum, line) => sum + line.qty, 0).toFixed(4));
  return (
    <>
      <header class="rx-top">
        <div class="rx-store">
          {logo ? <img src={logo} alt={p.company || p.store} onError={() => setFailedLogo(logo)} /> : <h1 dir="auto">{p.store || "Shift POS"}</h1>}
          {p.workspaceSaved === false && <small class="rx-unsaved" role="status">{t("Unsaved", "غير محفوظ")}</small>}
        </div>
        <div class={"rx-search register-search" + (times > 1 ? " has-times" : "")}>
          {times > 1 ? <b class="rx-times" dir="ltr">{times}×</b> : <Icon name="search" size={20} />}
          <input ref={search} disabled={p.loadingScanner} role="combobox" aria-autocomplete="list" autocomplete="off" spellcheck={false}
            enterKeyHint="done" aria-controls={scanMode ? "rx-suggestions" : undefined} aria-expanded={scanMode && searching}
            aria-activedescendant={scanMode && searching && suggestions.length ? "rx-option-" + active : undefined}
            aria-label={t("Search products or barcode", "البحث بالاسم أو الباركود")}
            placeholder={phone ? t("Search or scan", "ابحث أو امسح") : t("Scan a barcode or search products", "امسح الباركود أو ابحث عن صنف")}
            value={query}
            onFocus={() => setSearchOpen(true)} onBlur={() => setSearchOpen(false)}
            onInput={event => { setQuery(event.currentTarget.value); setSearchOpen(true); setSelected(0); }}
            onKeyDown={event => {
              if (event.isComposing) return;
              if (event.key === "Escape") {
                event.preventDefault();
                clearSearch();
              } else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
                event.preventDefault();
                submit();
              } else step(event);
            }} />
          {searching && !scanMode && (numeric || matches.length > 0) && <span class="rx-enter-hint" aria-hidden="true">
            <kbd>↵</kbd>{numeric ? t("look up barcode", "بحث بالباركود") : t("add", "إضافة")}
          </span>}
          {query
            ? <button type="button" class="rx-icon" aria-label={t("Clear search", "مسح البحث")} onClick={() => { clearSearch(); search.current?.focus(); }}><Icon name="x" size={18} /></button>
            : <kbd>{keys.search}</kbd>}
          <button type="button" class="rx-icon rx-camera" title={t("Scan with camera", "المسح بالكاميرا")}
            aria-label={t("Scan with camera", "المسح بالكاميرا")} onClick={() => p.onAction("barcode")}><Icon name="barcode" size={20} /></button>
          {status && !searching && <div class="rx-scan-status" role="status" key={status}>
            <Icon name={p.loadingScanner ? "barcode" : "check"} size={16} /><span dir="auto">{status}</span>
          </div>}
          {scanMode && searching && (
            <div id="rx-suggestions" class="rx-suggestions" role="listbox" aria-label={t("Matching products", "الأصناف المطابقة")}>
              {suggestions.map((item, index) => (
                <button key={item.name} type="button" id={"rx-option-" + index} role="option" aria-selected={index === active}
                  onPointerDown={event => event.preventDefault()}
                  onClick={() => item.barcodes?.includes(term) ? submit() : add(item)}>
                  <span><strong dir="auto">{item.title}</strong>
                    <small dir="auto">{[item.item_code, item.uom, item.barcodes?.[0]].filter(Boolean).join(" · ")}</small></span>
                  <b dir="ltr">{item.price === null ? "—" : format(item.price)}</b>
                </button>
              ))}
              {!suggestions.length && <p>{t("No matching products", "لا توجد أصناف مطابقة")}</p>}
            </div>
          )}
        </div>
        {/* As wide as the ticket below, so the search ends where the items do. */}
        <div class="rx-top-side">
        {!phone && <HeldMenu p={p} t={t} format={format} />}
        {!phone && <div class="rx-modes" role="group" aria-label={t("Selling mode", "وضع البيع")}>
          <button type="button" aria-pressed={!scanMode} onClick={() => setMode(false)}
            title={t("Product tiles beside the ticket", "بطاقات الأصناف بجانب الفاتورة")}>
            <Icon name="grid" size={17} /><span>{t("Browse", "تصفح")}</span></button>
          <button type="button" aria-pressed={scanMode} onClick={() => setMode(true)}
            title={t("A wide cart table for barcode selling", "جدول سلة واسع للبيع بالباركود")}>
            <Icon name="barcode" size={17} /><span>{t("Scan", "مسح")}</span></button>
        </div>}
        {!phone && !p.returnMode && <ClearCart p={p} t={t} className="rx-top-button" />}
        {/* Without a keyboard shortcut, phones still need a button for the quick actions. */}
        {phone && <button type="button" class="rx-top-button" onClick={() => onTool("commands")} aria-label={t("Quick actions", "إجراءات سريعة")}
          title={t("Quick actions", "إجراءات سريعة")}><Icon name="command" size={18} /></button>}
        {phone && <button type="button" class={"rx-top-button rx-shift" + (p.shiftOpen ? " is-open" : "")} disabled={p.busy || p.allowed?.session === false}
          title={p.shiftActionLabel} onClick={() => p.onAction("session")}>
          <i aria-hidden="true" /><span>{p.shiftActionLabel}</span></button>}
        </div>
      </header>
      {scanMode ? (
        <section class={"rx-stage is-scan sale-panel" + (p.returnMode ? " is-return" : "")}>
          <div class="rx-table">
            {p.batchActions}
            <DynamicCart p={p} format={value => p.awaitingListPrice ? "—" : format(value)} openStudio={openLayout} focusSearch={focusSearch} />
          </div>
          <div class="rx-ticket">
            {ticket.header}{ticket.context}
            <LastItem p={p} t={t} format={format} last={last} />
            {ticket.footer}
            {p.rowInspector && <div class="rx-inspector">{p.rowInspector}</div>}
          </div>
        </section>
      ) : (
        <div class={"rx-stage is-browse" + (p.returnMode ? " is-return" : "") + (ticketOpen ? " is-ticket-open" : "")}>
          <ProductBrowser key={p.store + ":" + p.cashier} p={p} t={t} format={format} matches={matches} term={term} active={active}
            onAdd={add} onReset={clearSearch} />
          <section class="rx-ticket sale-panel" aria-label={t("Current sale", "البيع الحالي")}>
            {ticket.header}{ticket.context}
            <TicketLines p={p} t={t} format={value => p.awaitingListPrice ? "—" : format(value)} last={last} focusSearch={focusSearch} />
            {ticket.footer}
            {p.rowInspector && <div class="rx-inspector">{p.rowInspector}</div>}
          </section>
          {phone && !ticketOpen && (p.lines.length > 0 || p.returnMode || p.orders.length > 0) && (
            <button type="button" class="rx-cart-bar" onClick={() => setTicketOpen(true)}>
              <b class="rx-cart-count">{units}</b>
              <span>{p.returnMode ? t("View return", "عرض المرتجع") : p.lines.length ? t("View cart", "عرض السلة") : t("Held orders", "الطلبات المعلقة")}</span>
              {p.lines.length > 0 && <strong dir="ltr">{p.awaitingListPrice ? "—" : format(p.totals.payable)} <small>{p.currency}</small></strong>}
            </button>
          )}
        </div>
      )}
      {tool === "commands" && <Commands commands={commandList()} lang={p.lang} close={() => onTool()} />}
      {tool === "layout" && !phone && <LayoutStudio p={p} onClose={() => onTool()} />}
    </>
  );
}
