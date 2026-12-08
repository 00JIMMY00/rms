import { type ComponentChildren } from "preact";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import { Icon } from "./Icon";
import { DynamicCart } from "./DynamicCart";
import { LayoutStudio } from "./LayoutStudio";
import { heightFor, layoutFor, withLayout, type CartLayout, type SavedView } from "./cartLayout";
import "./reference.css";
import "./future.css";
import "./workstation.css";
import "./sidebar.css";
import {Commands, type Command} from "./Commands";
import { registerPath, type PurchasingList } from "./routes";
import { useKeyboardScanner } from "./useKeyboardScanner";
import { shortcutKey, type CheckoutAction, type CheckoutShortcuts } from "./shortcuts";

export type Page = "pos" | "invoices" | "payments" | "settings" | "documents";
export type ShellAction =
  | "new"
  | "customer"
  | "context"
  | "profile"
  | "help"
  | "discount"
  | "note"
  | "hold"
  | "clear"
  | "pay"
  | "session"
  | "returnMode"
  | "barcode";
export interface Choice {
  name: string;
  title: string;
  parent_product_category?: string | null;
}
export interface ShellProduct extends Choice {
  product_category: string;
  category_title?: string;
  item_code?: string;
  price: number | null;
  uom?: string | null;
  image?: string | null;
  stock?: number | null;
  has_options?: number | boolean;
  has_modifiers?: number | boolean;
  barcodes?: string[];
  description?:string; has_batch?:boolean; has_serial?:boolean;
}
export interface ShellLine {
  itemCode?: string;
  id: string;
  product?: string;
  title: string;
  qty: number;
  rate: number;
  amount: number;
  uom?: string | null;
  barcode?: string;
  details?: string;
  locked?: boolean;
  whole?: boolean;
  discountPercent?: number;
  customFields?: Record<string,string|number>;
}
export interface Preferences {
  cartLayout?:CartLayout;
  rowHeight?:number;
  savedViews?:SavedView[];
  theme?: "day" | "night";
  density: "compact" | "comfortable";
  columns: { barcode: boolean; discount: boolean };
  showCatalog: boolean;
}
export interface ShellProps {
  returnMode?: boolean;
  lang: "ar" | "en";
  onLanguage(): void;
  page: Page;
  onPage(page: Page): void;
  canUseDocuments?: boolean;
  activePurchasingList?: PurchasingList;
  purchasingOverview?: boolean;
  onPurchasingOverview(): void;
  onPurchasingList(list: PurchasingList): void;
  canViewInvoices?: boolean;
  cashier: string;
  store: string;
  company?: string;
  companyLogo?: string;
  currency: string;
  catalogCurrency?: string;
  catalogBasePrices?: boolean;
  awaitingListPrice?: boolean;
  orders: Choice[];
  order: string;
  onOrder(name: string): void;
  customer: string;
  priceList: string;
  products: ShellProduct[];
  categories: Choice[];
  lines: ShellLine[];
  totals: {
    subtotal: number;
    discount: number;
    tax: number | null;
    total: number;
    payable: number;
  };
  note?: string;
  workspaceSaved?: boolean;
  shiftActionLabel: string;
  busy?: boolean;
  dialogOpen?: boolean;
  checkoutShortcuts: CheckoutShortcuts;
  onFastCheckout(action: CheckoutAction): void;
  onShowSaleWarnings?(): void;
  scanReset: number;
  preferences: Preferences;
  onPreferences(next: Preferences): void;
  allowed?: Partial<Record<ShellAction, boolean>>;
  onAction(action: ShellAction): void;
  onAdd(product: ShellProduct): void;
  canScan: boolean;
  loadingScanner: boolean;
  onScan(code:string, fallback?:ShellProduct):string|undefined;
  onCreateItem?():void;
  onQuantity(id: string, qty: number): void;
  onInspect?(id:string):void;
  inspectedId?:string | null;
  selectedIds?:string[];
  onSelection?(ids:string[]):void;
  rowInspector?:ComponentChildren;
  batchActions?:ComponentChildren;
  onCustomField?(id:string,field:string,value:string|number):void;
  children?: ComponentChildren;
}

type Translate = (en: string, ar: string) => string;
const pageLinks = [
  ["pos", "store", "Point of sale", "نقطة البيع", "Scan items and make a sale", "امسح الأصناف وأتمم عملية البيع"],
  ["invoices", "receipt", "Invoices", "الفواتير", "View sales invoices and returns", "اعرض فواتير البيع والمرتجعات"],
  ["payments", "wallet", "Payments", "المدفوعات", "View and record payments", "اعرض المدفوعات وسجّلها"],
] as const;

const purchasingLinks = [
  ["invoices", "receipt", "Purchase Invoice", "فاتورة الشراء", "Browse supplier invoices and balances", "تصفح فواتير الموردين والأرصدة"],
  ["material-requests", "list", "Material Request", "طلب المواد", "View requests and track what is still due to arrive", "اعرض طلبات المواد وتابع الأصناف التي لم تصل بعد"],
] as const;

function Sidebar({ p, t }: { p: ShellProps; t: Translate }) {
  const initials = p.cashier
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  const [fullscreenError, setFullscreenError] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [purchasingExpanded, setPurchasingExpanded] = useState(false);
  const wide = expanded || purchasingExpanded;
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const purchasingToggle = useRef<HTMLButtonElement>(null);
  const wasOnOverview = useRef(p.purchasingOverview);
  useLayoutEffect(() => {
    if (wasOnOverview.current && !p.purchasingOverview && !expanded) setPurchasingExpanded(false);
    wasOnOverview.current = p.purchasingOverview;
  }, [p.purchasingOverview, expanded]);
  function collapse() {
    setExpanded(false);
    setPurchasingExpanded(false);
  }
  function leaveNavigation() {
    if (!expanded) setPurchasingExpanded(false);
  }
  function openPage(page: Page) {
    leaveNavigation();
    p.onPage(page);
  }
  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  }
  const toggleLabel = wide
    ? t("Collapse sidebar", "طي الشريط الجانبي")
    : t("Expand sidebar", "توسيع الشريط الجانبي");
  return (
    <>
      {wide && (
        <button
          type="button"
          tabIndex={-1}
          class="register-sidebar-backdrop"
          aria-hidden="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            if (expanded) return;
            collapse();
            sidebarToggle.current?.focus();
          }}
        />
      )}
      <aside
        class="sidebar register-sidebar"
        data-expanded={wide ? "true" : undefined}
        onBlur={(event) => {
          if (
            purchasingExpanded && !expanded && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)
            && window.matchMedia("(max-width: 650px)").matches
          ) collapse();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !wide || expanded) return;
          event.stopPropagation();
          collapse();
          sidebarToggle.current?.focus();
        }}
      >
        <div class="register-sidebar-heading">
          {wide && (
            <button type="button" class="register-sidebar-brand" onClick={() => openPage("pos")}>
              <svg viewBox="0 0 40 40" aria-hidden="true">
                <path d="M11 9h24l-5 8H6zm-1 14h24l-5 8H5z" />
              </svg>
              <span>Shift POS</span>
            </button>
          )}
          <button
            type="button"
            ref={sidebarToggle}
            class="register-sidebar-toggle"
            title={wide ? toggleLabel : t(
              "Expand sidebar · Keep navigation open while switching screens",
              "توسيع الشريط الجانبي · أبقِ التنقل مفتوحًا عند تبديل الشاشات",
            )}
            aria-label={toggleLabel}
            aria-expanded={wide}
            aria-controls="register-sidebar-content"
            onClick={() => wide ? collapse() : setExpanded(true)}
          >
            <Icon name={wide ? "sidebarCollapse" : "sidebarExpand"} size={21} />
          </button>
        </div>
        <div class="register-sidebar-content" id="register-sidebar-content">
          <nav aria-label={t("Register navigation", "التنقل في نقطة البيع")}>
            <ul class="register-nav-tree">
              {pageLinks.map(([page, icon, en, ar, help, helpAr]) => (
                <li key={page}>
                  <button
                    type="button"
                    disabled={page === "invoices" && p.canViewInvoices === false}
                    class={"register-nav-item" + (p.page === page ? " active" : "")}
                    title={t(en, ar) + " · " + t(help, helpAr)}
                    aria-label={t(en, ar)}
                    aria-current={p.page === page ? "page" : undefined}
                    onClick={() => openPage(page)}
                  >
                    <Icon name={icon} size={20} />
                    <span>{t(en, ar)}</span>
                  </button>
                </li>
              ))}
              {p.canUseDocuments && (
                <li>
                  <button
                    type="button"
                    ref={purchasingToggle}
                    class={"register-nav-item register-nav-parent" + (p.page === "documents" ? " active" : "")}
                    title={t("Purchasing · View store metrics, invoices, and material requests", "المشتريات · اعرض مؤشرات الفرع والفواتير وطلبات المواد")}
                    aria-current={p.purchasingOverview ? "page" : undefined}
                    aria-label={t("Purchasing", "المشتريات")}
                    aria-expanded={purchasingExpanded}
                    aria-controls="purchasing-links"
                    onClick={() => {
                      setPurchasingExpanded(!p.purchasingOverview || !purchasingExpanded);
                      p.onPurchasingOverview();
                    }}
                  >
                    <Icon name="package" size={20} />
                    <span>{t("Purchasing", "المشتريات")}</span>
                    <Icon name={purchasingExpanded ? "chevronDown" : "chevronRight"} size={15} />
                  </button>
                  <ul class="register-nav-children" id="purchasing-links" hidden={!purchasingExpanded}>
                    {purchasingLinks.map(([list, icon, en, ar, help, helpAr]) => (
                      <li key={list}>
                        <a
                          class="register-nav-item"
                          href={registerPath("documents", list)}
                          title={t(en, ar) + " · " + t(help, helpAr)}
                          aria-current={p.activePurchasingList === list ? "location" : undefined}
                          onClick={(event) => {
                            if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                            event.preventDefault();
                            leaveNavigation();
                            if (!expanded) purchasingToggle.current?.focus();
                            p.onPurchasingList(list);
                          }}
                        >
                          <Icon name={icon} size={17} />
                          <span>{t(en, ar)}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </li>
              )}
            </ul>
          </nav>
          <div class="register-sidebar-tools">
            <button
              type="button"
              class={"register-nav-item" + (p.page === "settings" ? " active" : "")}
              title={t("Settings", "الإعدادات")}
              aria-label={t("Settings", "الإعدادات")}
              aria-current={p.page === "settings" ? "page" : undefined}
              onClick={() => openPage("settings")}
            >
              <Icon name="settings" size={20} />
              <span>{t("Settings", "الإعدادات")}</span>
            </button>
            <button
              type="button"
              class="register-nav-item"
              aria-label={t("Switch to Arabic", "Switch to English")}
              title={t("Switch to Arabic", "Switch to English")}
              onClick={p.onLanguage}
            >
              <Icon name="globe" size={19} />
              <span>{t("العربية", "English")}</span>
            </button>
            <button
              type="button"
              class="register-nav-item"
              title={t("Fullscreen", "ملء الشاشة")}
              aria-label={t("Toggle fullscreen", "ملء الشاشة")}
              onClick={fullscreen}
            >
              <Icon name="fullscreen" size={18} />
              <span>{t("Fullscreen", "ملء الشاشة")}</span>
            </button>
            <button
              type="button"
              class="register-nav-item"
              title={t("Keyboard shortcuts", "اختصارات الكيبورد")}
              aria-label={t("Keyboard shortcuts", "اختصارات الكيبورد")}
              onClick={() => { leaveNavigation(); p.onAction("help"); }}
            >
              <Icon name="keyboard" size={19} />
              <span>{t("Keyboard shortcuts", "اختصارات الكيبورد")}</span>
            </button>
            <button
              type="button"
              class="register-nav-item register-sidebar-profile"
              title={[p.cashier, p.store].filter(Boolean).join(" · ")}
              aria-label={t("Cashier profile", "ملف الكاشير")}
              onClick={() => { leaveNavigation(); p.onAction("profile"); }}
            >
              <span class="register-sidebar-avatar">{initials || <Icon name="user" size={15} />}</span>
              <span class="register-sidebar-profile-name" dir="auto">{p.cashier || t("Profile", "الملف الشخصي")}</span>
            </button>
          </div>
        </div>
        {fullscreenError && (
          <button
            class="toast"
            role="status"
            onClick={() => setFullscreenError(false)}
          >
            {t("Fullscreen unavailable", "ملء الشاشة غير متاح")}
          </button>
        )}
      </aside>
    </>
  );
}

function Cart({ p, t, format, openStudio, focusSearch }: {
  p: ShellProps;
  t: Translate;
  format(n: number): string;
  openStudio(): void;
  focusSearch(): void;
}) {
  const disabled = (action: ShellAction) =>
    p.busy || p.allowed?.[action] === false;
  const count = p.lines.reduce((sum, line) => sum + line.qty, 0);
  const amount = (value: number | null) =>
    p.awaitingListPrice || value === null ? "—" : format(value);
  return (
    <section class={p.returnMode ? "sale-panel refund-cart" : "sale-panel"}>
      {p.batchActions}
      <DynamicCart p={p} format={amount} openStudio={openStudio} focusSearch={focusSearch} />
      <div class="register-footer">
        <div class="footer-count">
          <strong>{p.lines.length}</strong>
          <span>{t("lines", "أصناف")}</span>
          <small>
            {Number(count.toFixed(4))} {t("units", "قطعة")}
          </small>
        </div>
        <div class="footer-actions">
          <button
            class={p.totals.discount ? "tool-active" : ""}
            disabled={disabled("discount")}
            title={t("Invoice discount", "خصم الفاتورة")}
            onClick={() => p.onAction("discount")}
          >
            <Icon name="percent" size={16} />
            <span>{t("Discount", "خصم")}</span>
          </button>
          <button
            class={p.note ? "tool-active" : ""}
            disabled={disabled("note")}
            title={t("Invoice details and note", "تفاصيل وملاحظة الفاتورة")}
            onClick={() => p.onAction("note")}
          >
            <Icon name="note" size={16} />
            <span>{t("Details", "التفاصيل")}</span>
          </button>
          <button
            disabled={!p.lines.length || disabled("hold")}
            title={t("Hold invoice", "تعليق الفاتورة") + " · " + p.checkoutShortcuts.hold}
            onClick={() => p.onAction("hold")}
          >
            <Icon name="hold" size={16} />
            <span>{t("Hold", "تعليق")}</span>
            <kbd>{p.checkoutShortcuts.hold}</kbd>
          </button>
          {p.allowed?.returnMode && <button aria-pressed={!!p.returnMode} class={p.returnMode ? "tool-active" : ""}
            disabled={p.busy} title={t("Return without invoice", "إرجاع بدون فاتورة")} onClick={() => p.onAction("returnMode")}>
            <Icon name="return" size={16}/><span>{p.returnMode ? t("Exit return", "إنهاء وضع الإرجاع") : t("Return", "إرجاع")}</span>
          </button>}
          <button
            class="footer-clear"
            disabled={!p.lines.length || disabled("clear")}
            title={t("Clear cart", "إفراغ السلة")}
            aria-label={t("Clear cart", "إفراغ السلة")}
            onClick={() => p.onAction("clear")}
          >
            <Icon name="trash" size={16} />
          </button>
        </div>
        <div class="footer-totals">
          <div>
            <span>{t("Subtotal", "المجموع")}</span>
            <b>{amount(p.totals.subtotal)}</b>
          </div>
          <div>
            <span>{t("Discount", "الخصم")}</span>
            <b>{p.awaitingListPrice ? "—" : "−" + amount(p.totals.discount)}</b>
          </div>
          <div>
            <span>{t("Tax", "الضريبة")}</span>
            <b>{amount(p.totals.tax)}</b>
          </div>
        </div>
        <div class="footer-total">
          <span>{t("Total", "الإجمالي")}</span>
          <strong dir="ltr">
            {amount(p.totals.total)} <small>{p.currency}</small>
          </strong>
        </div>
        <button
          class="checkout-button"
          disabled={!p.lines.length || disabled("pay")}
          onClick={() => p.onAction("pay")}
        >
          <span>
            <Icon name="creditcard" size={19} />
            {p.returnMode ? t("Review return", "مراجعة المرتجع") : t("Charge", "تحصيل")}
          </span>
          <b dir="ltr">{amount(p.totals.payable)}</b>
          <kbd>{p.checkoutShortcuts.pay}</kbd>
        </button>
      </div>
    </section>
  );
}

function savedFavorites(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

interface CatalogProps {
  p: ShellProps;
  t: Translate;
  format(n: number): string;
  mobile: boolean;
  close(): void;
  matches: ShellProduct[];
  resetSearch(): void;
}
function Catalog({
  p,
  t,
  format,
  mobile,
  close,
  matches,
  resetSearch,
}: CatalogProps) {
  const [category, setCategory] = useState("");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const key = "rms.retail-pos.favorites." + p.cashier + "." + p.store;
  const [favorites, setFavorites] = useState(
    () => new Set(savedFavorites(key))
  );
  const [view, setView] = useState<"list" | "grid">("list");
  const [limit, setLimit] = useState(96);
  const scroller = useRef<HTMLDivElement>(null);
  const parentMap = useMemo(
    () => new Map(p.categories.map((c) => [c.name, c.parent_product_category])),
    [p.categories]
  );
  useEffect(() => {
    if (category && !parentMap.has(category)) setCategory("");
  }, [category, parentMap]);
  function ancestors(name: string) {
    const names = new Set<string>();
    while (name && !names.has(name)) {
      names.add(name);
      name = parentMap.get(name) || "";
    }
    return names;
  }
  const counts = useMemo(() => {
    const counts = new Map<string, number>();
    p.products.forEach((product) =>
      ancestors(product.product_category).forEach((name) =>
        counts.set(name, 1 + (counts.get(name) || 0))
      )
    );
    return counts;
  }, [p.products, parentMap]);
  const filtered = useMemo(
    () =>
      matches.filter(
        (product) =>
          (!category || ancestors(product.product_category).has(category)) &&
          (!onlyFavorites || favorites.has(product.name))
      ),
    [matches, category, parentMap, onlyFavorites, favorites]
  );
  useEffect(() => {
    setLimit(96);
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [filtered, view]);
  const quantities = useMemo(() => {
    const result = new Map<string, number>();
    p.lines.forEach((line) => {
      if (line.product)
        result.set(line.product, (result.get(line.product) || 0) + line.qty);
    });
    return result;
  }, [p.lines]);
  function toggleFavorite(id: string) {
    const next = new Set(favorites);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFavorites(next);
    try {
      localStorage.setItem(key, JSON.stringify(Array.from(next)));
    } catch {
      /* Keep this register's view usable without storage. */
    }
  }
  return (
    <aside class={"catalog-panel " + (mobile ? "mobile-open" : "")}>
      <div class="catalog-heading">
        <Icon name="grid" size={17} />
        <h2>{p.catalogBasePrices ? t("Products · base prices", "الأصناف · الأسعار الأساسية") : t("Products", "الأصناف")}</h2>
        <small>{filtered.length}</small>
        {p.onCreateItem && <button type="button" class="icon-button" title={t("Create item","إنشاء صنف")} aria-label={t("Create item","إنشاء صنف")} onClick={p.onCreateItem}><Icon name="plus" size={16}/></button>}
        <button
          class="icon-button close-catalog"
          aria-label={t("Hide products", "إخفاء الأصناف")}
          title={t("Hide products", "إخفاء الأصناف")}
          onClick={close}
        >
          <Icon name="x" size={16} />
        </button>
      </div>
      <div class="catalog-tools">
        <select
          aria-label={t("Product category", "قسم الأصناف")}
          value={category}
          onChange={(e) => setCategory(e.currentTarget.value)}
        >
          <option value="">
            {t("All products", "كل الأصناف")} ({p.products.length})
          </option>
          {p.categories.map((c) => (
            <option key={c.name} value={c.name}>
              {c.title} ({counts.get(c.name) || 0})
            </option>
          ))}
        </select>
        <button
          class={"favorite-filter " + (onlyFavorites ? "active" : "")}
          aria-label={t("Favorites", "المفضلة")}
          title={t("Favorites", "المفضلة")}
          aria-pressed={onlyFavorites}
          onClick={() => setOnlyFavorites(!onlyFavorites)}
        >
          <Icon name="star" size={16} />
        </button>
        <div class="view-toggle">
          {(["grid", "list"] as const).map((mode) => (
            <button
              key={mode}
              class={view === mode ? "active" : ""}
              title={
                mode === "grid"
                  ? t("Product grid", "عرض شبكة")
                  : t("Product list", "عرض قائمة")
              }
              aria-label={
                mode === "grid"
                  ? t("Product grid", "عرض شبكة")
                  : t("Product list", "عرض قائمة")
              }
              aria-pressed={view === mode}
              onClick={() => setView(mode)}
            >
              <Icon name={mode} size={16} />
            </button>
          ))}
        </div>
      </div>
      <div
        ref={scroller}
        class={"product-grid " + (view === "list" ? "list-view" : "")}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (
            limit < filtered.length &&
            el.scrollHeight - el.scrollTop - el.clientHeight < 350
          )
            setLimit((n) => Math.min(filtered.length, n + 96));
        }}
      >
        {filtered.slice(0, limit).map((product) => {
          const qty = quantities.get(product.name) || 0;
          const canAdd =
            !p.busy && (product.price !== null || product.has_options);
          const favorite = favorites.has(product.name);
          return (
            <div
              key={product.name}
              class={"product-card " + (qty ? "in-cart" : "")}
            >
              <button
                class="shell-card-hit"
                disabled={!canAdd}
                title={product.title}
                aria-label={t("Add", "إضافة") + " " + product.title}
                onClick={() => p.onAdd(product)}
              ></button>
              <div class="product-image">
                {product.image ? (
                  <img
                    loading="lazy"
                    decoding="async"
                    src={product.image}
                    alt=""
                  />
                ) : (
                  <Icon name="package" size={34} />
                )}
                {qty > 0 && <span class="product-quantity">{qty}</span>}
                <span class="product-plus">
                  <Icon name="plus" size={15} />
                </span>
              </div>
              <div class="product-info">
                <strong>{product.title}</strong>
                <small dir="auto">{[product.item_code, product.uom].filter(Boolean).join(" · ")}</small>
                <div>
                  <b>
                    {product.price !== null
                      ? format(product.price)
                      : product.has_options
                      ? t("Options", "خيارات")
                      : "—"}
                  </b>
                  {product.price !== null && <span>{p.catalogCurrency || p.currency}</span>}
                  {product.stock != null && product.stock < 20 && (
                    <small class="low-stock">
                      {product.stock} {t("left", "متبقي")}
                    </small>
                  )}
                </div>
              </div>
              <button
                class={"shell-favorite " + (favorite ? "marked" : "")}
                aria-label={
                  (favorite
                    ? t("Remove favorite", "إزالة من المفضلة")
                    : t("Add favorite", "إضافة إلى المفضلة")) +
                  " " +
                  product.title
                }
                title={t("Favorite", "المفضلة")}
                aria-pressed={favorite}
                onClick={() => toggleFavorite(product.name)}
              >
                <Icon name="star" size={15} />
              </button>
            </div>
          );
        })}
        {!filtered.length && (
          <div class="no-products">
            <Icon name="search" size={30} />
            <h3>{t("No matching products", "لا توجد أصناف مطابقة")}</h3>
            <p>
              {t(
                "Try a different name or category.",
                "جرّب اسمًا أو قسمًا مختلفًا."
              )}
            </p>
            <button
              class="button secondary"
              onClick={() => {
                setCategory("");
                setOnlyFavorites(false);
                resetSearch();
              }}
            >
              {t("Reset filters", "إعادة ضبط الفلاتر")}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}

function Register({
  p,
  t,
  format,
}: {
  p: ShellProps;
  t: Translate;
  format(n: number): string;
}) {
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [selected, setSelected] = useState(0);
  const [failedLogo, setFailedLogo] = useState<string>();
  const logo = p.companyLogo !== failedLogo ? p.companyLogo : undefined;
  const [scanFeedback, setScanFeedback] = useState<{ title: string; token: number }>();
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isNarrow, setIsNarrow] = useState(() => matchMedia("(max-width: 899px)").matches);
  const search = useRef<HTMLInputElement>(null);
  const lastScanReset = useRef(p.scanReset);
  useLayoutEffect(() => {
    if (lastScanReset.current === p.scanReset || p.busy) return;
    lastScanReset.current = p.scanReset;
    setQuery("");
    setSelected(0);
    setSearchOpen(false);
    setScanFeedback(undefined);
    search.current?.focus();
  }, [p.scanReset, p.busy]);
  const catalogToggle = useRef<HTMLButtonElement>(null);
  const catalogVisible = isNarrow ? mobileOpen : p.preferences.showCatalog;
  const [commandsOpen, setCommandsOpen] = useState(false);
  const night = p.preferences.theme !== "day";
  const toggleTheme = () => p.onPreferences({ ...p.preferences, theme: night ? "day" : "night" });
  const layout = layoutFor(p.preferences);
  const commands: Command[] = [
    {
      label: t("Customize columns", "تخصيص الأعمدة"),
      description: t(
        "Add, hide, reorder, resize, and save your layout",
        "أضف وأخف ورتب الأعمدة واحفظ التخطيط"
      ),
      icon: "columns",
      keywords: "layout تخطيط",
      shortcut: p.checkoutShortcuts.layout,
      run: () => setColumnsOpen(true),
    },
    {
      label: layout.locked ? t("Unlock layout", "فتح قفل التخطيط") : t("Lock layout", "قفل التخطيط"),
      description: t("Keep column positions and widths in place", "تثبيت ترتيب الأعمدة وعرضها"),
      icon: "shield",
      run: () => p.onPreferences(withLayout(p.preferences, { ...layout, locked: !layout.locked })),
    },
    {
      label: t("Adjust row height", "تعديل ارتفاع الصف"),
      description: t(
        `Current ${heightFor(p.preferences)} px · choose 24–48 px`,
        `الحالي ${heightFor(p.preferences)} بكسل · اختر من 24 إلى 48`
      ),
      keywords: "density touch spacing كثافة",
      icon: "sliders",
      run: () => setColumnsOpen(true),
    },
    {
      label: catalogVisible
        ? t("Hide product catalog", "إخفاء الكاتالوج")
        : t("Show product catalog", "عرض الكاتالوج"),
      description: t("Change catalog visibility", "تغيير عرض الأصناف"),
      icon: "grid",
      run: toggleCatalog,
    },
    {
      label: night ? t("Switch to daylight", "المظهر النهاري") : t("Switch to night", "المظهر الليلي"),
      description: t("Change the register appearance", "تغيير مظهر الكاشير"),
      keywords: "theme dark light",
      icon: night ? "sun" : "moon",
      run: toggleTheme,
    },
    {
      label: t("Keyboard shortcuts", "اختصارات لوحة المفاتيح"),
      description: t("Edit register shortcuts", "عدّل اختصارات نقطة البيع"),
      icon: "keyboard",
      shortcut: p.checkoutShortcuts.help,
      run: () => p.onAction("help"),
    },
  ];
  if (p.onShowSaleWarnings) commands.unshift({
    label: t("Review pending sales", "مراجعة عمليات البيع المعلّقة"),
    description: t("Show checkout warnings you dismissed", "اعرض تنبيهات الدفع التي أخفيتها"),
    icon: "receipt",
    run: p.onShowSaleWarnings,
  });
  for (const [action, label, description, icon, shortcut] of [
    ["new", t("New sale", "بيع جديد"), t("Start a fresh cart", "افتح سلة جديدة"), "plus", ""],
    [
      "discount",
      t("Apply order discount", "خصم الفاتورة"),
      t("Apply a discount to this sale", "تطبيق خصم على البيع"),
      "percent",
      "",
    ],
    [
      "hold",
      t("Hold current order", "تعليق الطلب الحالي"),
      t("Save this cart for later", "حفظ الطلب لوقت لاحق"),
      "clock",
      p.checkoutShortcuts.hold,
    ],
    [
      "pay",
      t("Open checkout", "فتح الدفع"),
      t("Review totals and collect payment", "مراجعة المبلغ والتحصيل"),
      "creditcard",
      p.checkoutShortcuts.pay,
    ],
  ] as const) {
    if (p.allowed?.[action] !== false && (action === "new" || p.lines.length))
      commands.push({ label, description, icon, shortcut, run: () => p.onAction(action) });
  }
  const text = query.trim().toLocaleLowerCase();
  const searchIndexText = useMemo(() => p.products.map(item =>
    [item.title, item.name, item.item_code, item.description, ...(item.barcodes || [])]
      .filter(Boolean).join("\n").toLocaleLowerCase()
  ), [p.products]);
  const matches = useMemo(() => text
    ? p.products.filter((_, i) => searchIndexText[i].includes(text))
    : p.products, [p.products, searchIndexText, text]);
  const options = matches.slice(0, 8);
  const searchIndex = Math.max(0, Math.min(options.length - 1, selected));
  const searchActive = searchOpen && Boolean(text);
  const focus = () => {
    search.current?.focus();
    search.current?.select();
  };
  const allowed = (action: ShellAction) =>
    !p.busy && p.allowed?.[action] !== false;
  useEffect(() => {
    const media = matchMedia("(max-width: 899px)");
    const handle = () => {
      setIsNarrow(media.matches);
      setMobileOpen(false);
    };
    media.addEventListener("change", handle);
    return () => media.removeEventListener("change", handle);
  }, []);
  useLayoutEffect(() => {
    if (!mobileOpen || p.dialogOpen || columnsOpen || commandsOpen) return;
    const handle = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        setMobileOpen(false);
        catalogToggle.current?.focus();
      }
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [mobileOpen, p.dialogOpen, columnsOpen, commandsOpen]);
  useLayoutEffect(() => {
    setQuery("");
    setSearchOpen(false);
    setMobileOpen(false);
  }, [p.order, p.store]);
  useLayoutEffect(() => {
    if (mobileOpen) document.querySelector<HTMLButtonElement>(".close-catalog")?.focus();
  }, [mobileOpen]);
  useLayoutEffect(() => {
    if (searchActive) document.getElementById("shell-option-" + searchIndex)?.scrollIntoView({ block: "nearest" });
  }, [searchIndex, searchActive]);
  function toggleCatalog() {
    if (isNarrow) setMobileOpen(!mobileOpen);
    else
      p.onPreferences({
        ...p.preferences,
        showCatalog: !p.preferences.showCatalog,
      });
  }
  function add(product: ShellProduct) {
    if (p.busy) return;
    p.onAdd(product);
    setQuery("");
    setSelected(0);
  }
  useEffect(()=>{if(!scanFeedback)return; const timer=setTimeout(()=>setScanFeedback(undefined),1800); return ()=>clearTimeout(timer);},[scanFeedback]);
  function scanProduct(code: string, fallback?: ShellProduct) {
    const title = p.onScan(code, fallback);
    if (title) setScanFeedback({ title, token: Date.now() });
  }
  function submitSearch() {
    if (!text || !p.canScan) return;
    const item = /^\d+$/.test(text) ? undefined : options[searchIndex];
    void scanProduct(query.trim(), item);
    setQuery("");setSelected(0);
  }
  useKeyboardScanner(search, p.canScan && !p.dialogOpen && !columnsOpen && !commandsOpen && !mobileOpen, (code, submit) => {
    setQuery(submit ? "" : code);
    setSelected(0);
    setSearchOpen(!submit);
    if (submit) void scanProduct(code);
  });
  return (
    <>
      <div class="register-toolbar">
        {(logo || p.workspaceSaved === false) && (
          <div class="workstation-title">
            {logo && <h1><img src={logo} alt={p.company || p.store} onError={() => setFailedLogo(logo)} /></h1>}
            {p.workspaceSaved === false && <span class="workspace-save-warning" role="status">{t("Unsaved", "غير محفوظ")}</span>}
          </div>
        )}
        <div class="register-search">
          <Icon name="search" size={17} />
          <input
            ref={search}
            disabled={p.loadingScanner}
            role="combobox"
            aria-autocomplete="list"
            aria-controls="product-search-results"
            aria-expanded={searchActive}
            aria-activedescendant={
              searchActive && options.length
                ? "shell-option-" + searchIndex
                : undefined
            }
            aria-label={t(
              "Search products or barcode",
              "البحث بالاسم أو الباركود"
            )}
            placeholder={t(
              "Scan or search items…",
              "امسح أو ابحث عن صنف…"
            )}
            value={query}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => setSearchOpen(false)}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              setSearchOpen(true);
              setSelected(0);
            }}
            onKeyDown={(e) => {
              if (e.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                setQuery("");
                setSearchOpen(false);
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setSearchOpen(true);
                setSelected(
                  Math.max(
                    0,
                    Math.min(
                      options.length - 1,
                      searchIndex + (e.key === "ArrowDown" ? 1 : -1)
                    )
                  )
                );
              }
              if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                void submitSearch();
              }
            }}
          />
          {query ? (
            <button
              class="toolbar-icon search-clear"
              aria-label={t("Clear search", "مسح البحث")}
              onClick={() => {
                setQuery("");
                focus();
              }}
            >
              <Icon name="x" size={14} />
            </button>
          ) : (
            <kbd>{p.checkoutShortcuts.search}</kbd>
          )}
          <button
            class="toolbar-icon scan-button"
            title={t("Barcode scanner", "ماسح الباركود")}
            aria-label={t("Scan with camera", "المسح بالكاميرا")}
            onClick={() => p.onAction("barcode")}
          >
            <Icon name="barcode" size={19} />
          </button>
          {!searchActive && (p.loadingScanner || scanFeedback) && (
            <div class="scan-feedback" role="status">
              <Icon name="barcode" size={14}/>
              <span>{p.loadingScanner ? t("Loading barcode catalog…", "جارٍ تحميل دليل الباركود…") : scanFeedback?.title}</span>
            </div>
          )}
          {searchActive && (
            <div
              id="product-search-results"
              class="search-results"
              role="listbox"
              aria-label={t("Matching products", "الأصناف المطابقة")}
            >
              {options.map((item, index) => (
                <button
                  key={item.name}
                  id={"shell-option-" + index}
                  class={
                    "search-result " + (searchIndex === index ? "active" : "")
                  }
                  role="option"
                  aria-selected={index === searchIndex}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => {if(item.barcodes?.includes(query.trim()))submitSearch();else add(item);}}
                >
                  <span>
                    <strong>{item.title}</strong>
                    <small>
                      {[item.uom, item.barcodes?.[0]]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                  <b class="search-result-price">
                    {item.price === null ? "—" : format(item.price)}
                  </b>
                </button>
              ))}
              {!options.length && (
                <div class="search-no-results">
                  {t("No matching products", "لا توجد أصناف مطابقة")}
                </div>
              )}
            </div>
          )}
        </div>
        <div class={p.returnMode ? "sale-context refund-cart" : "sale-context"}>
          <label
            class="order-select-wrapper"
            title={t("Switch order", "تبديل الطلب")}
          >
            <Icon name="receipt" size={16} />
            <select
              aria-label={t("Current order", "الطلب الحالي")}
              value={p.order}
              disabled={p.busy}
              onChange={(e) => p.onOrder(e.currentTarget.value)}
            >
              {!p.orders.some((order) => order.name === p.order) && (
                <option value={p.order}>
                  {p.returnMode ? t("Return without invoice", "إرجاع بدون فاتورة") : p.order || t("New sale", "بيع جديد")}
                </option>
              )}
              {p.orders.map((order) => (
                <option key={order.name} value={order.name}>
                  {order.title}
                </option>
              ))}
            </select>
          </label>
          <button
            class="toolbar-new"
            disabled={!allowed("new")}
            title={t("New sale", "بيع جديد")}
            aria-label={t("New sale", "بيع جديد")}
            onClick={() => p.onAction("new")}
          >
            <Icon name="plus" size={17} />
          </button>
          <button
            class="toolbar-customer shell-chooser"
            disabled={!allowed("customer")}
            title={[p.customer, t("Customer", "العميل"), p.checkoutShortcuts.customer].filter(Boolean).join(" · ")}
            aria-keyshortcuts={p.checkoutShortcuts.customer}
            onClick={() => p.onAction("customer")}
          >
            <Icon name="user" size={16} />
            <span class="context-value">
              <small>{t("Customer", "العميل")}</small>
              <b dir="auto">{p.customer || t("Customer", "العميل")}</b>
            </span>
            <kbd>{p.checkoutShortcuts.customer}</kbd>
          </button>
          <button
            class="toolbar-prices shell-chooser"
            disabled={!allowed("context")}
            aria-label={t("Price list", "قائمة الأسعار") + " · " + p.priceList}
            title={t("Order context and price list", "إعدادات الطلب وقائمة الأسعار") + " · " + p.priceList}
            onClick={() => p.onAction("context")}
          >
            <Icon name="tag" size={15} />
            <span class="context-value">
              <small>{t("Price list", "قائمة الأسعار")}</small>
              <b dir="auto">{p.priceList}</b>
            </span>
            <Icon name="chevronDown" size={12} />
          </button>
          <button
            class="toolbar-icon layout-launcher"
            aria-label={t("Customize layout", "تخصيص التخطيط")}
            aria-expanded={columnsOpen}
            title={t("Customize columns", "تخصيص الأعمدة") + " · " + p.checkoutShortcuts.layout}
            onClick={() => setColumnsOpen(true)}
          >
            <Icon name="columns" size={17} />
            <span>{t("Layout", "تخطيط")}</span>
            <small>{layout.columns.filter(column => column.visible).length}</small>
          </button>
        </div>
        <button
          class={
            "toolbar-icon catalog-toggle " + (catalogVisible ? "active" : "")
          }
          title={t("Show / hide product catalog", "إظهار / إخفاء الأصناف")}
          aria-label={t(
            "Toggle product catalog",
            "إظهار أو إخفاء كاتالوج الأصناف"
          )}
          ref={catalogToggle}
          aria-pressed={catalogVisible}
          onClick={toggleCatalog}
        >
          <Icon name="grid" size={18} />
          <span>{t("Catalog", "الكتالوج")}</span>
        </button>
        <button class="toolbar-icon theme-toggle" title={night?t("Switch to daylight theme","التبديل للمظهر النهاري"):t("Switch to night theme","التبديل للمظهر الليلي")} onClick={toggleTheme}><Icon name={night?"sun":"moon"} size={17}/></button>
        <button
          class="toolbar-icon command-launcher"
          title={t("Quick actions", "إجراءات سريعة") + " · " + p.checkoutShortcuts.commands}
          aria-label={t("Quick actions", "إجراءات سريعة")}
          onClick={() => setCommandsOpen(true)}
        >
          <Icon name="command" size={17} />
          <span>{t("Quick actions", "إجراءات سريعة")}</span>
        </button>
        <button
          type="button"
          class="toolbar-icon shift-action"
          disabled={!allowed("session")}
          title={p.shiftActionLabel}
          aria-label={p.shiftActionLabel}
          onClick={() => p.onAction("session")}
        >
          <Icon name="clock" size={16} />
          <span>{p.shiftActionLabel}</span>
        </button>
      </div>
      <div
        class={
          "pos-layout " + (!p.preferences.showCatalog ? "catalog-hidden " : "") + (p.rowInspector ? "has-inspector" : "")
        }
      >
        <Cart key={p.order} p={p} t={t} format={format} openStudio={()=>setColumnsOpen(true)} focusSearch={focus} />
        {p.rowInspector ? <aside class="catalog-panel mobile-open">{p.rowInspector}</aside> : <Catalog
          key={p.store + ":" + p.cashier}
          p={p}
          t={t}
          format={format}
          matches={matches}
          mobile={mobileOpen}
          close={() => { toggleCatalog(); catalogToggle.current?.focus(); }}
          resetSearch={() => setQuery("")}
        />}
      </div>
      {commandsOpen && <Commands commands={commands} lang={p.lang} close={()=>setCommandsOpen(false)}/>}
      {columnsOpen && (
        <LayoutStudio p={p} onClose={() => setColumnsOpen(false)} />
      )}
    </>
  );
}

export default function Shell(p: ShellProps) {
  const t: Translate = (en, ar) => (p.lang === "ar" ? ar : en);
  const latest = useRef(p);
  useEffect(() => {
    document.documentElement.lang = p.lang;
    document.documentElement.dir = p.lang === "ar" ? "rtl" : "ltr";
  }, [p.lang]);
  // Register shortcuts run against the same render as the visible cart.
  useLayoutEffect(() => {
    latest.current = p;
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const key = shortcutKey(event);
      const keys = p.checkoutShortcuts;
      const direct = p.page !== "pos" ? undefined
        : key === keys.save ? "save" : key === keys.saveAndPrint ? "saveAndPrint" : undefined;
      if (direct) event.preventDefault();
      if (
        p.busy ||
        p.dialogOpen ||
        event.repeat ||
        document.querySelector('[role="dialog"], dialog[open]')
      )
        return;
      if (direct) {
        const editing = document.activeElement;
        if (editing instanceof HTMLInputElement && editing.closest(".sale-panel, .item-inspector")) {
          // Finish the cell edit before reading the checkout cart.
          editing.blur();
          queueMicrotask(() => latest.current.onFastCheckout(direct));
        } else p.onFastCheckout(direct);
        return;
      }
      // The purchasing register handles its own search and checkout shortcuts.
      if (p.page === "documents" && document.querySelector(".pr-entry:not([hidden]) .pr-register, .pr-readonly")) return;
      if (key === keys.commands || key === keys.layout) {
        event.preventDefault();
        const selector = key === keys.commands ? ".command-launcher" : ".layout-launcher";
        if (p.page !== "pos") p.onPage("pos");
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(selector)?.click());
        return;
      }
      const typing = document.activeElement?.matches(
        'input, textarea, select, [contenteditable="true"]'
      );
      if (key === keys.search || (key === keys.searchAlt && (key !== "/" || !typing))) {
        event.preventDefault();
        const focusSearch = () => {
          const input = document.querySelector<HTMLInputElement>(
            ".register-search input"
          );
          input?.focus();
          input?.select();
        };
        if (p.page === "pos") focusSearch();
        else {
          p.onPage("pos");
          requestAnimationFrame(focusSearch);
        }
        return;
      }
      if (key === keys.help && (key !== "?" || !typing)) {
        event.preventDefault();
        p.onAction("help");
        return;
      }
      if (p.page !== "pos") return;
      const actions: Record<string, ShellAction> = {
        [p.checkoutShortcuts.customer]: "customer",
        [p.checkoutShortcuts.hold]: "hold",
        [p.checkoutShortcuts.pay]: "pay",
      };
      const action =
        key === keys.payAlt
          ? "pay"
          : actions[key];
      if (action) {
        event.preventDefault();
        if (
          p.allowed?.[action] !== false &&
          (action === "customer" || p.lines.length)
        )
          p.onAction(action);
      }
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [p]);
  const format = useMemo(() => {
    const format = new Intl.NumberFormat("en-EG", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return (value: number) => format.format(value);
  }, []);
  const heading =
    p.page === "settings"
      ? t("Settings", "الإعدادات")
      : p.page === "documents" ? t("Purchasing", "المشتريات")
      : p.page === "payments"
      ? t("Payments", "المدفوعات")
      : t("Invoices", "الفواتير");
  return (
    <div class={"app-shell dense-register future-register density-" + p.preferences.density} data-theme={p.preferences.theme || "night"}>
      <Sidebar p={p} t={t} />
      <main class="main-shell">
        <div class="workspace retail-workspace">
          {p.page === "pos" ? (
            <Register p={p} t={t} format={format} />
          ) : (
            <>
              <div class={p.page === "settings" ? "secondary-toolbar settings-toolbar" : "secondary-toolbar"}>
                <h1>{heading}</h1>
                <span>{p.store}</span>
                <button
                  class="button secondary"
                  onClick={() => p.onPage("pos")}
                >
                  <Icon name="store" size={15} />
                  {t("Back to selling", "العودة للبيع")}
                </button>
                <button
                  type="button"
                  class="toolbar-demo"
                  onClick={() => p.onAction("session")}
                >
                  {p.shiftActionLabel}
                </button>
              </div>
              {p.children}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
