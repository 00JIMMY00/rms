import { useEffect, useRef, useState } from "preact/hooks";
import { CellInput } from "../DynamicCart";
import { Icon, type IconName } from "../Icon";
import type { ShellAction, ShellLine, ShellProps } from "../Shell";
import { Menu, MenuItem } from "./Menu";

type Translate = (en: string, ar: string) => string;
type Format = (n: number) => string;
type Last = { id: string; token: number };

const isAllowed = (p: ShellProps, action: ShellAction) => !p.busy && p.allowed?.[action] !== false;
const unitCount = (lines: ShellLine[]) => Number(lines.reduce((sum, line) => sum + line.qty, 0).toFixed(4));

export function QuantityStepper({ p, t, line, large }: { p: ShellProps; t: Translate; line: ShellLine; large?: boolean }) {
  const disabled = !!p.busy || !!line.locked;
  const last = line.qty <= 1;
  return (
    <div class={"rx-stepper" + (large ? " is-large" : "")}>
      <button type="button" disabled={disabled} class={last ? "is-remove" : ""}
        aria-label={(last ? t("Remove", "حذف") : t("Decrease", "تقليل")) + " " + line.title}
        onClick={() => p.onQuantity(line.id, last ? 0 : Number((line.qty - 1).toFixed(6)))}>
        <Icon name={last ? "trash" : "minus"} size={large ? 20 : 16} />
      </button>
      <CellInput numeric min={0} whole={line.whole} label={t("Quantity of", "كمية") + " " + line.title}
        disabled={disabled} value={line.qty} onCommit={value => p.onQuantity(line.id, Number(value))} />
      <button type="button" disabled={disabled} aria-label={t("Increase", "زيادة") + " " + line.title}
        onClick={() => p.onQuantity(line.id, Number((line.qty + 1).toFixed(6)))}>
        <Icon name="plus" size={large ? 20 : 16} />
      </button>
    </div>
  );
}

export function HeldOrders({ p, t, format, onSelect }: { p: ShellProps; t: Translate; format: Format; onSelect(name: string): void }) {
  const waiting = p.orders.filter(order => order.name !== p.order);
  return <>
    <div class="rx-menu-heading"><b>{t("Held orders", "الطلبات المعلقة")}</b>
      <small>{p.lines.length
        ? t("Opening one holds the current sale", "فتح طلب يعلّق البيع الحالي تلقائيًا")
        : t("Pick up where you left off", "أكمل من حيث توقفت")}</small></div>
    {waiting.map(order => <MenuItem key={order.name} icon="receipt" label={order.name}
      detail={order.status} hint={order.total != null ? format(order.total) : undefined}
      onSelect={() => onSelect(order.name)} />)}
    {!waiting.length && <p class="rx-menu-empty">{t("No other orders are on hold.", "لا توجد طلبات معلقة أخرى.")}</p>}
  </>;
}

export function HeldMenu({ p, t, format }: { p: ShellProps; t: Translate; format: Format }) {
  const waiting = p.orders.filter(order => order.name !== p.order);
  return (
    <Menu className={"rx-held" + (waiting.length ? " has-orders" : "")} disabled={p.busy} width={300}
      label={`${t("Held orders", "الطلبات المعلقة")} (${waiting.length})`}
      trigger={<><Icon name="hold" size={16} /><span>{t("Held", "معلّق")}</span><b>{waiting.length}</b></>}>
      {close => <HeldOrders p={p} t={t} format={format} onSelect={name => { close(); p.onOrder(name); }} />}
    </Menu>
  );
}

export function TicketHeader({ p, t, format, onClose }: { p: ShellProps; t: Translate; format: Format; onClose?(): void }) {
  const count = unitCount(p.lines);
  const newSale = p.lines.length ? t("New sale · holds this one", "بيع جديد · مع تعليق الحالي") : t("New sale", "بيع جديد");
  return (
    <header class="rx-ticket-head">
      {onClose && <button type="button" class="rx-icon" aria-label={t("Back to products", "العودة إلى الأصناف")} onClick={onClose}>
        <Icon name={p.lang === "ar" ? "arrowRight" : "arrowLeft"} size={20} />
      </button>}
      <div class="rx-ticket-title">
        <h2 dir="auto">{p.returnMode ? t("Return", "مرتجع") : p.order || t("Current sale", "البيع الحالي")}</h2>
        <small>{p.lines.length
          ? `${p.lines.length} ${p.lines.length === 1 ? t("line", "صنف") : t("lines", "أصناف")} · ${count} ${count === 1 ? t("unit", "قطعة") : t("units", "قطعة")}`
          : t("No items yet", "لا توجد أصناف بعد")}</small>
      </div>
      {/* Wider screens keep held orders in the top bar. */}
      {onClose && <HeldMenu p={p} t={t} format={format} />}
      {/* While returning, an X reads as "leave the return", so the exit is spelled out instead. */}
      {p.returnMode
        ? <button type="button" class="rx-exit-return" disabled={p.busy} onClick={() => p.onAction("returnMode")}>
          {t("Exit return", "إنهاء الإرجاع")}</button>
        : <button type="button" class="rx-icon is-outlined is-clear" disabled={!p.lines.length || !isAllowed(p, "clear")}
          title={t("Clear cart", "إفراغ السلة")} aria-label={t("Clear cart", "إفراغ السلة")} onClick={() => p.onAction("clear")}>
          <Icon name="x" size={19} /></button>}
      <button type="button" class="rx-icon is-outlined" disabled={!isAllowed(p, "new")} title={newSale}
        aria-label={t("New sale", "بيع جديد")} onClick={() => p.onAction("new")}><Icon name="plus" size={19} /></button>
    </header>
  );
}

export function TicketContext({ p, t }: { p: ShellProps; t: Translate }) {
  return <>
    {p.returnMode && <div class="rx-return-banner">
      <Icon name="return" size={18} />
      <span>{p.returnInvoice
        ? <>{t("Returning invoice", "إرجاع الفاتورة")} <bdi>{p.returnInvoice}</bdi>. {t("Remove what the customer keeps.", "احذف ما يحتفظ به العميل.")}</>
        : t("Return without invoice. The total is paid back to the customer.", "إرجاع بدون فاتورة. يُرد الإجمالي إلى العميل.")}</span>
    </div>}
    <div class="rx-context">
      <button type="button" class="rx-customer" disabled={!isAllowed(p, "customer")} onClick={() => p.onAction("customer")}
        aria-keyshortcuts={p.checkoutShortcuts.customer} title={p.customer}>
        <span class="rx-customer-icon"><Icon name="user" size={18} /></span>
        <span><small>{t("Customer", "العميل")}</small><b dir="auto">{p.customer}</b></span>
        <kbd>{p.checkoutShortcuts.customer}</kbd>
      </button>
      <button type="button" class="rx-pricelist" disabled={!isAllowed(p, "context")} onClick={() => p.onAction("context")}
        aria-label={t("Price list", "قائمة الأسعار") + " · " + p.priceList} title={p.priceList}>
        <small>{t("Price list", "قائمة الأسعار")}</small><b dir="auto">{p.priceList}</b>
      </button>
    </div>
  </>;
}

export function EmptyTicket({ p, t, focusSearch }: { p: ShellProps; t: Translate; focusSearch(): void }) {
  return p.shiftOpen ? (
    <div class="rx-empty rx-ticket-empty">
      <span class="rx-scan-mark"><Icon name="barcode" size={34} /></span>
      <h3>{t("Ready to scan", "جاهز للمسح")}</h3>
      <p>{t("Scan a barcode or tap a product. Type 3* first to add three.", "امسح باركود أو اضغط على صنف. اكتب 3* أولًا لإضافة ثلاث قطع.")}</p>
      <button type="button" class="rx-button" onClick={focusSearch}>
        <Icon name="search" size={16} />{t("Search products", "البحث عن صنف")}<kbd>{p.checkoutShortcuts.search}</kbd>
      </button>
    </div>
  ) : (
    <div class="rx-empty rx-ticket-empty">
      <span class="rx-scan-mark"><Icon name="clock" size={32} /></span>
      <h3>{t("The shift is closed", "الوردية مغلقة")}</h3>
      <p>{t("Count the opening cash to start selling.", "أدخل رصيد الافتتاح لبدء البيع.")}</p>
      <button type="button" class="rx-button is-primary" onClick={() => p.onAction("session")}>{t("Start selling", "ابدأ البيع")}</button>
    </div>
  );
}

export function TicketLines({ p, t, format, last, focusSearch }: {
  p: ShellProps; t: Translate; format: Format; last: Last; focusSearch(): void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [current, setCurrent] = useState("");
  const focusable = p.lines.some(line => line.id === current) ? current : p.lines[0]?.id;
  useEffect(() => {
    if (last.id) list.current?.querySelector(`[data-line="${CSS.escape(last.id)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [last.token]);
  if (!p.lines.length) return <EmptyTicket p={p} t={t} focusSearch={focusSearch} />;
  function keydown(event: KeyboardEvent, line: ShellLine, index: number) {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const row = event.currentTarget as HTMLElement;
    const target = event.target as HTMLElement;
    if (target instanceof HTMLInputElement) {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") target.value = target.dataset.original || "";
      row.focus();
      return;
    }
    const rows = list.current?.children;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      (rows?.[Math.max(0, Math.min(p.lines.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))] as HTMLElement)?.focus();
    } else if (event.key === "Enter" && target === row) {
      event.preventDefault();
      p.onInspect?.(line.id);
    } else if (!p.busy && !line.locked && ["+", "=", "-", "Delete"].includes(event.key)) {
      event.preventDefault();
      const removed = event.key === "Delete" || (event.key === "-" && line.qty <= 1);
      p.onQuantity(line.id, removed ? 0 : Number((line.qty + (event.key === "-" ? -1 : 1)).toFixed(6)));
      if (removed) requestAnimationFrame(() =>
        (list.current?.children[Math.min(index, p.lines.length - 2)] as HTMLElement | undefined)?.focus());
    }
  }
  return (
    <ul class="rx-lines" ref={list} aria-label={t("Current order items", "أصناف الفاتورة الحالية")}>
      {p.lines.map((line, index) => (
        <li key={line.id} data-line={line.id} tabIndex={focusable === line.id ? 0 : -1} aria-label={line.title}
          class={"rx-line" + (p.inspectedId === line.id ? " is-open" : "")}
          onFocus={() => setCurrent(line.id)} onKeyDown={event => keydown(event, line, index)}>
          {last.id === line.id && <span class="rx-line-flash" key={last.token} aria-hidden="true" />}
          <button type="button" class="rx-line-info" tabIndex={-1} onClick={() => p.onInspect?.(line.id)}
            aria-label={t("Details for", "تفاصيل") + " " + line.title}>
            <strong dir="auto">{line.title}</strong>
            <small><bdi dir="ltr">{format(line.rate)}</bdi>{line.uom && <> / <bdi>{line.uom}</bdi></>}</small>
            {line.details && <small class="rx-line-details" dir="auto">{line.details}</small>}
          </button>
          <QuantityStepper p={p} t={t} line={line} />
          <b class="rx-line-amount" dir="ltr">{format(line.amount)}</b>
        </li>
      ))}
    </ul>
  );
}

/** Scan mode shows the item that just went in, large enough to confirm at arm's length. */
export function LastItem({ p, t, format, last }: {
  p: ShellProps; t: Translate; format: Format; last: Last;
}) {
  const line = p.lines.find(row => row.id === last.id) || p.lines[p.lines.length - 1];
  // The cart table beside it already invites the first scan.
  if (!line) return <div class="rx-last"><small>{t("The last item you add shows here.", "يظهر هنا آخر صنف تضيفه.")}</small></div>;
  const image = p.products.find(product => product.name === line.product)?.image;
  return (
    <div class="rx-last">
      <small>{t("Last item", "آخر صنف")}</small>
      <div class="rx-last-card" key={last.token}>
        {image && <img src={image} alt="" />}
        <strong dir="auto">{line.title}</strong>
        <span><bdi dir="ltr">{format(line.rate)}</bdi>{line.uom && <> / {line.uom}</>}</span>
      </div>
      <QuantityStepper p={p} t={t} line={line} large />
      {p.onInspect && <button type="button" class="rx-link" onClick={() => p.onInspect?.(line.id)}>{t("Open item details", "عرض تفاصيل الصنف")}</button>}
    </div>
  );
}

export function TicketFooter({ p, t, format }: { p: ShellProps; t: Translate; format: Format }) {
  const amount = (value: number | null) => p.awaitingListPrice || value === null ? "—" : format(value);
  const { totals } = p;
  const priced = totals.tax !== null && !p.awaitingListPrice;
  const rounding = Number((totals.payable - totals.total).toFixed(2));
  const empty = !p.lines.length;
  const action = (id: ShellAction, icon: IconName, label: string, title: string, options: { on?: boolean; off?: boolean; hint?: string } = {}) => (
    <button type="button" class="rx-action" title={title + (options.hint ? " · " + options.hint : "")} aria-pressed={options.on}
      disabled={options.off || !isAllowed(p, id)} onClick={() => p.onAction(id)}>
      <Icon name={icon} size={18} /><span>{label}</span>
    </button>
  );
  const quick = p.quickPay;
  return (
    <footer class="rx-ticket-foot">
      <div class="rx-actions">
        {action("discount", "percent", t("Discount", "خصم"), t("Invoice discount", "خصم الفاتورة"), { on: !!totals.discount })}
        <button type="button" class="rx-action is-return" aria-pressed={p.returnMode} disabled={!isAllowed(p, "returnMode")}
          title={p.returnMode ? t("Exit return", "إنهاء الإرجاع") : t("Return without invoice", "إرجاع بدون فاتورة")}
          onClick={() => p.onAction("returnMode")}>
          <Icon name="return" size={18} /><span>{t("Return", "إرجاع")}</span>
        </button>
        {action("hold", "hold", t("Hold", "تعليق"), t("Hold this order", "تعليق هذا الطلب"), { off: empty, hint: p.checkoutShortcuts.hold })}
        <Menu className="rx-action" label={t("More order actions", "إجراءات أخرى للطلب")} disabled={p.busy}
          trigger={<><Icon name="more" size={18} /><span>{t("More", "المزيد")}</span></>}>
          {close => <>
            <MenuItem icon="note" label={t("Note", "ملاحظة")} detail={p.note || t("Invoice details and note", "تفاصيل وملاحظة الفاتورة")}
              disabled={!isAllowed(p, "note")} onSelect={() => { close(); p.onAction("note"); }} />
            <MenuItem icon="tag" label={t("Price list and order type", "قائمة الأسعار ونوع الطلب")} detail={p.priceList}
              disabled={!isAllowed(p, "context")} onSelect={() => { close(); p.onAction("context"); }} />
            <MenuItem icon="trash" danger label={t("Clear cart", "إفراغ السلة")} disabled={empty || !isAllowed(p, "clear")}
              onSelect={() => { close(); p.onAction("clear"); }} />
          </>}
        </Menu>
      </div>
      <dl class={"rx-totals" + (priced ? "" : " is-pricing")}>
        <div><dt>{t("Subtotal", "المجموع")}</dt><dd dir="ltr">{amount(totals.subtotal)}</dd></div>
        {totals.discount > 0 && <div class="is-discount"><dt>{t("Discount", "الخصم")}</dt><dd dir="ltr">−{amount(totals.discount)}</dd></div>}
        <div><dt>{t("Tax", "الضريبة")}</dt><dd dir="ltr">{amount(totals.tax)}</dd></div>
        {priced && rounding !== 0 && <div><dt>{t("Rounding", "التقريب")}</dt><dd dir="ltr">{rounding > 0 ? "+" : "−"}{format(Math.abs(rounding))}</dd></div>}
        <div class="rx-grand"><dt>{p.returnMode ? t("Refund", "المسترد") : t("Total", "الإجمالي")}</dt>
          <dd dir="ltr">{amount(totals.payable)} <small>{p.currency}</small></dd></div>
      </dl>
      <div class={"rx-pay" + (quick && !p.returnMode ? " has-quick" : "")}>
        {quick && !p.returnMode && (
          <button type="button" class="rx-quick-pay" disabled={empty || !isAllowed(p, "pay") || !priced}
            title={(quick.action === "saveAndPrint"
              ? t("Take the exact amount and print the receipt", "تحصيل المبلغ بالضبط وطباعة الإيصال")
              : t("Take the exact amount without printing", "تحصيل المبلغ بالضبط بدون طباعة")) + " · " + p.checkoutShortcuts[quick.action]}
            onClick={() => p.onFastCheckout(quick.action)}>
            <span>{t("Exact", "بالضبط")} {quick.method === "Cash" ? t("cash", "نقدًا") : quick.method}</span>
            <kbd>{p.checkoutShortcuts[quick.action]}</kbd>
          </button>
        )}
        <button type="button" class="rx-charge" disabled={empty || !isAllowed(p, "pay")} onClick={() => p.onAction("pay")}>
          <span>{p.returnMode ? t("Review return", "مراجعة المرتجع") : t("Charge", "تحصيل")}</span>
          <b dir="ltr">{amount(totals.payable)}</b>
          <kbd>{p.checkoutShortcuts.pay}</kbd>
        </button>
      </div>
    </footer>
  );
}
