import { Fragment, type ComponentChildren } from "preact";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import { Icon } from "./Icon";
import "./reference.css";

export type Page = "pos" | "invoices" | "payments" | "settings";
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
  | "barcode"
  | "confirm";
export interface Choice {
  name: string;
  title: string;
  parent_product_category?: string | null;
}
export interface ShellProduct extends Choice {
  product_category: string;
  price: number | null;
  uom?: string | null;
  image?: string | null;
  stock?: number | null;
  has_options?: number | boolean;
  has_modifiers?: number | boolean;
  barcodes?: string[];
}
export interface ShellLine {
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
}
export interface Preferences {
  density: "compact" | "comfortable";
  columns: { barcode: boolean; discount: boolean };
  showCatalog: boolean;
}
export interface ShellProps {
  lang: "ar" | "en";
  onLanguage(): void;
  page: Page;
  onPage(page: Page): void;
  canViewInvoices?: boolean;
  cashier: string;
  store: string;
  currency: string;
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
  sessionLabel: string;
  busy?: boolean;
  dialogOpen?: boolean;
  preferences: Preferences;
  onPreferences(next: Preferences): void;
  allowed?: Partial<Record<ShellAction, boolean>>;
  onAction(action: ShellAction): void;
  onAdd(product: ShellProduct): void;
  onQuantity(id: string, qty: number): void;
  children?: ComponentChildren;
}

type Translate = (en: string, ar: string) => string;
const pageLinks = [
  ["pos", "store", "Point of sale", "نقطة البيع"],
  ["invoices", "receipt", "Invoices", "الفواتير"],
  ["payments", "wallet", "Payments", "المدفوعات"],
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
  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  }
  return (
    <aside class="sidebar">
      <button
        class="brand-icon"
        aria-label={t("Point of sale", "نقطة البيع")}
        title="Shift POS · Arab ERP"
        onClick={() => p.onPage("pos")}
      >
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <path d="M11 9h24l-5 8H6zm-1 14h24l-5 8H5z" />
        </svg>
      </button>
      <nav>
        {pageLinks.map(([page, icon, en, ar]) => (
          <button
            key={page}
            disabled={page === "invoices" && p.canViewInvoices === false}
            class={"nav-item " + (p.page === page ? "active" : "")}
            title={t(en, ar)}
            aria-label={t(en, ar)}
            aria-current={p.page === page ? "page" : undefined}
            onClick={() => p.onPage(page)}
          >
            <Icon name={icon} size={21} />
            <span>{t(en, ar)}</span>
          </button>
        ))}
      </nav>
      <div class="sidebar-bottom">
        <button
          class="toolbar-language"
          aria-label={t("Switch to Arabic", "Switch to English")}
          title={t("العربية", "English")}
          onClick={p.onLanguage}
        >
          {t("ع", "EN")}
        </button>
        <button
          class="nav-item"
          title={t("Fullscreen", "ملء الشاشة")}
          aria-label={t("Toggle fullscreen", "ملء الشاشة")}
          onClick={fullscreen}
        >
          <Icon name="fullscreen" size={18} />
        </button>
        <button
          class="nav-item"
          title={t("Keyboard shortcuts", "اختصارات الكيبورد")}
          aria-label={t("Keyboard shortcuts", "اختصارات الكيبورد")}
          onClick={() => p.onAction("help")}
        >
          <Icon name="keyboard" size={19} />
        </button>
        <button
          class={"nav-item " + (p.page === "settings" ? "active" : "")}
          title={t("Settings", "الإعدادات")}
          aria-label={t("Settings", "الإعدادات")}
          onClick={() => p.onPage("settings")}
        >
          <Icon name="settings" size={20} />
        </button>
        <button
          class="avatar"
          title={[p.cashier, p.store].filter(Boolean).join(" · ")}
          aria-label={t("Cashier profile", "ملف الكاشير")}
          onClick={() => p.onAction("profile")}
        >
          {initials || <Icon name="user" size={14} />}
        </button>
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
  );
}

function ColumnOptions({
  p,
  t,
  onClose,
}: {
  p: ShellProps;
  t: Translate;
  onClose(): void;
}) {
  const element = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    element.current?.showModal();
  }, []);
  return (
    <dialog
      ref={element}
      class="modal shell-column-dialog"
      aria-label={t("Table columns", "أعمدة الجدول")}
      onClose={onClose}
      onClick={(event) => {
        if (event.target !== element.current) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          onClose();
      }}
    >
      <div class="modal-heading">
        <h2>{t("Make the table yours", "خصص جدول البيع")}</h2>
        <button
          class="icon-button"
          aria-label={t("Close", "إغلاق")}
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </div>
      <div class="modal-body">
        {(["barcode", "discount"] as const).map((key) => (
          <label class="toggle-row" key={key}>
            <span>
              {key === "barcode"
                ? t("Barcode", "الباركود")
                : t("Line discount", "خصم الصنف")}
            </span>
            <input
              type="checkbox"
              checked={p.preferences.columns[key]}
              onChange={(e) =>
                p.onPreferences({
                  ...p.preferences,
                  columns: {
                    ...p.preferences.columns,
                    [key]: e.currentTarget.checked,
                  },
                })
              }
            />
          </label>
        ))}
        <button class="button primary full-width" onClick={onClose}>
          {t("Done", "تم")}
        </button>
      </div>
    </dialog>
  );
}

function Cart({
  p,
  t,
  format,
  focusSearch,
}: {
  p: ShellProps;
  t: Translate;
  format(n: number): string;
  focusSearch(): void;
}) {
  const [details, setDetails] = useState("");
  const { barcode, discount } = p.preferences.columns;
  const disabled = (action: ShellAction) =>
    p.busy || p.allowed?.[action] === false;
  const count = p.lines.reduce((sum, line) => sum + line.qty, 0);
  const amount = (value: number | null) =>
    value === null ? "—" : format(value);
  return (
    <section class="sale-panel">
      <div class="cart-scroll">
        <table class="cart-table">
          <thead>
            <tr>
              <th class="line-number">#</th>
              <th>
                {t("Item", "الصنف")}
                <span class="item-count">{p.lines.length}</span>
              </th>
              {barcode && (
                <th class="barcode-column">{t("Barcode", "الباركود")}</th>
              )}
              <th class="quantity-heading">{t("Quantity", "الكمية")}</th>
              <th class="number-cell unit-price-cell">{t("Price", "السعر")}</th>
              {discount && <th class="number-cell">{t("Disc. %", "خصم ٪")}</th>}
              <th class="number-cell">{t("Total", "الإجمالي")}</th>
              <th class="row-action-cell"></th>
            </tr>
          </thead>
          <tbody>
            {p.lines.map((line, index) => {
              const expanded = details === line.id;
              const locked = line.locked || p.busy;
              return (
                <Fragment key={line.id}>
                  <tr class={expanded ? "expanded-row" : ""}>
                    <td class="line-number">
                      {String(index + 1).padStart(2, "0")}
                    </td>
                    <td>
                      <div class="cart-product">
                        <div>
                          <strong title={line.title}>{line.title}</strong>
                          <small>{line.uom}</small>
                        </div>
                      </div>
                    </td>
                    {barcode && (
                      <td class="barcode-column mono">{line.barcode || "—"}</td>
                    )}
                    <td>
                      <div class="quantity-control">
                        <button
                          disabled={locked}
                          aria-label={t("Decrease", "تقليل") + " " + line.title}
                          onClick={() =>
                            p.onQuantity(line.id, Math.max(0, line.qty - 1))
                          }
                        >
                          <Icon name="minus" size={13} />
                        </button>
                        <input
                          type="number"
                          min="0"
                          step={line.whole ? "1" : "any"}
                          value={line.qty}
                          aria-label={
                            t("Quantity of", "كمية") + " " + line.title
                          }
                          disabled={locked}
                          onChange={(e) => {
                            const el = e.currentTarget;
                            if (
                              el.value !== "" &&
                              el.validity.valid &&
                              Number.isFinite(el.valueAsNumber)
                            )
                              p.onQuantity(line.id, el.valueAsNumber);
                            else el.value = String(line.qty);
                          }}
                        />
                        <button
                          disabled={locked}
                          aria-label={t("Increase", "زيادة") + " " + line.title}
                          onClick={() => p.onQuantity(line.id, line.qty + 1)}
                        >
                          <Icon name="plus" size={13} />
                        </button>
                      </div>
                    </td>
                    <td class="number-cell unit-price-cell">
                      {format(line.rate)}
                    </td>
                    {discount && (
                      <td class="number-cell">
                        {line.discountPercent
                          ? line.discountPercent + "%"
                          : "—"}
                      </td>
                    )}
                    <td class="number-cell line-total">
                      {format(line.amount)}
                    </td>
                    <td class="row-action-cell">
                      <button
                        class={
                          "icon-button row-detail-button " +
                          (expanded ? "active" : "")
                        }
                        aria-label={
                          t("Details for", "تفاصيل") + " " + line.title
                        }
                        aria-expanded={expanded}
                        onClick={() => setDetails(expanded ? "" : line.id)}
                      >
                        <Icon name="more" size={17} />
                      </button>
                    </td>
                  </tr>
                  {expanded && (
                    <tr class="item-details-row">
                      <td colSpan={6 + Number(discount) + Number(barcode)}>
                        <div class="item-details">
                          <span>
                            <Icon name="package" size={16} />
                            {line.details ||
                              [line.title, line.uom]
                                .filter(Boolean)
                                .join(" · ")}
                          </span>
                          {!line.locked && (
                            <button
                              class="danger-text"
                              disabled={p.busy}
                              onClick={() => p.onQuantity(line.id, 0)}
                            >
                              <Icon name="trash" size={15} />
                              {t("Remove", "حذف")}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {!p.lines.length && (
          <div class="empty-cart">
            <span>
              <Icon name="barcode" size={44} />
            </span>
            <h3>{t("Scan or add an item", "امسح الباركود أو أضف صنفًا")}</h3>
            <p>
              {t("F2 to search · Enter to add", "F2 للبحث · Enter للإضافة")}
            </p>
            <button class="button secondary" onClick={focusSearch}>
              <Icon name="search" size={17} />
              {t("Find an item", "ابحث عن صنف")}
              <kbd>F2</kbd>
            </button>
          </div>
        )}
      </div>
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
            title={t("Order note", "ملاحظة الطلب")}
            onClick={() => p.onAction("note")}
          >
            <Icon name="note" size={16} />
            <span>{t("Note", "ملاحظة")}</span>
          </button>
          <button
            disabled={!p.lines.length || disabled("hold")}
            title={t("Hold order · F8", "تعليق الطلب · F8")}
            onClick={() => p.onAction("hold")}
          >
            <Icon name="hold" size={16} />
            <span>{t("Hold", "تعليق")}</span>
          </button>
          <button
            class="shell-confirm"
            disabled={!p.lines.length || disabled("confirm")}
            title={t(
              "Confirm and send for preparation",
              "تأكيد وإرسال للتجهيز"
            )}
            aria-label={t("Send for preparation", "إرسال للتجهيز")}
            onClick={() => p.onAction("confirm")}
          >
            <Icon name="utensils" size={16} />
          </button>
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
            <b>{format(p.totals.subtotal)}</b>
          </div>
          <div>
            <span>{t("Discount", "الخصم")}</span>
            <b>−{format(p.totals.discount)}</b>
          </div>
          <div>
            <span>{t("Tax", "الضريبة")}</span>
            <b>{amount(p.totals.tax)}</b>
          </div>
        </div>
        <div class="footer-total">
          <span>{t("Total", "الإجمالي")}</span>
          <strong dir="ltr">
            {format(p.totals.total)} <small>{p.currency}</small>
          </strong>
        </div>
        <button
          class="checkout-button"
          disabled={!p.lines.length || disabled("pay")}
          onClick={() => p.onAction("pay")}
        >
          <span>
            <Icon name="creditcard" size={19} />
            {t("Charge", "تحصيل")}
          </span>
          <b dir="ltr">{format(p.totals.payable)}</b>
          <kbd>F9</kbd>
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
        <h2>{t("Products", "الأصناف")}</h2>
        <small>{filtered.length}</small>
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
          ★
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
                <small>{product.uom}</small>
                <div>
                  <b>
                    {product.price !== null
                      ? format(product.price)
                      : product.has_options
                      ? t("Options", "خيارات")
                      : "—"}
                  </b>
                  {product.price !== null && <span>{p.currency}</span>}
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
                {favorite ? "★" : "☆"}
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
  const [noMatch, setNoMatch] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isNarrow, setIsNarrow] = useState(
    () => matchMedia("(max-width: 899px)").matches
  );
  const search = useRef<HTMLInputElement>(null);
  const catalogVisible = isNarrow ? mobileOpen : p.preferences.showCatalog;
  const text = query.trim().toLocaleLowerCase();
  const matches = useMemo(
    () =>
      text
        ? p.products.filter(
            (item) =>
              item.title.toLocaleLowerCase().includes(text) ||
              item.name.toLocaleLowerCase().includes(text) ||
              item.barcodes?.some((code) => code.includes(text))
          )
        : p.products,
    [p.products, text]
  );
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
    if (!mobileOpen) return;
    const handle = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !p.dialogOpen && !columnsOpen)
        setMobileOpen(false);
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [mobileOpen, p.dialogOpen, columnsOpen]);
  useEffect(() => {
    if (!noMatch) return;
    const timer = setTimeout(() => setNoMatch(false), 2300);
    return () => clearTimeout(timer);
  }, [noMatch]);
  useEffect(() => {
    setQuery("");
    setSearchOpen(false);
    setMobileOpen(false);
  }, [p.order, p.store]);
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
  function submitSearch() {
    if (!text || p.busy) return;
    const item = matches.find(product => product.barcodes?.includes(query.trim())) || options[searchIndex];
    if (item) add(item);
    else setNoMatch(true);
  }
  return (
    <>
      <div class="register-toolbar">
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
                {p.order || t("New order", "طلب جديد")}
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
          title={t("New order", "طلب جديد")}
          aria-label={t("New order", "طلب جديد")}
          onClick={() => p.onAction("new")}
        >
          <Icon name="plus" size={17} />
        </button>
        <div class="register-search">
          <Icon name="search" size={17} />
          <input
            ref={search}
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
              "Scan barcode or search an item…",
              "امسح الباركود أو ابحث عن صنف…"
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
            <kbd>F2</kbd>
          )}
          <button
            class="toolbar-icon scan-button"
            title={t("Barcode scanner", "ماسح الباركود")}
            aria-label={t("Barcode scanner help", "مساعدة ماسح الباركود")}
            onClick={() => p.onAction("barcode")}
          >
            <Icon name="barcode" size={19} />
          </button>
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
                  onClick={() => add(item)}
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
        <button
          class="toolbar-customer shell-chooser"
          disabled={!allowed("customer")}
          title={t("Customer · F4", "العميل · F4")}
          onClick={() => p.onAction("customer")}
        >
          <Icon name="user" size={16} />
          <span>{p.customer || t("Customer", "العميل")}</span>
          <Icon name="chevronDown" size={12} />
        </button>
        <button
          class="toolbar-prices shell-chooser"
          disabled={!allowed("context")}
          title={t(
            "Order context and price list",
            "إعدادات الطلب وقائمة الأسعار"
          )}
          onClick={() => p.onAction("context")}
        >
          <Icon name="tag" size={15} />
          <span>{p.priceList || t("Order type", "نوع الطلب")}</span>
          <Icon name="chevronDown" size={12} />
        </button>
        <button
          class="toolbar-icon"
          aria-label={t("Table columns", "أعمدة الجدول")}
          title={t("Table columns", "أعمدة الجدول")}
          onClick={() => setColumnsOpen(true)}
        >
          <Icon name="sliders" size={17} />
        </button>
        <button
          class={
            "toolbar-icon catalog-toggle " + (catalogVisible ? "active" : "")
          }
          title={t("Show / hide product catalog", "إظهار / إخفاء الأصناف")}
          aria-label={t(
            "Toggle product catalog",
            "إظهار أو إخفاء كاتالوج الأصناف"
          )}
          aria-pressed={catalogVisible}
          onClick={toggleCatalog}
        >
          <Icon name="grid" size={18} />
        </button>
        <button
          class="toolbar-demo"
          disabled={!allowed("session")}
          title={t("Cashier session", "وردية الكاشير")}
          onClick={() => p.onAction("session")}
        >
          {p.sessionLabel}
        </button>
      </div>
      <div
        class={
          "pos-layout " + (!p.preferences.showCatalog ? "catalog-hidden" : "")
        }
      >
        <Cart key={p.order} p={p} t={t} format={format} focusSearch={focus} />
        <Catalog
          key={p.store + ":" + p.cashier}
          p={p}
          t={t}
          format={format}
          matches={matches}
          mobile={mobileOpen}
          close={toggleCatalog}
          resetSearch={() => setQuery("")}
        />
      </div>
      {columnsOpen && (
        <ColumnOptions p={p} t={t} onClose={() => setColumnsOpen(false)} />
      )}
      {noMatch && (
        <div class="toast" role="status">
          {t("No matching item found", "لم يتم العثور على الصنف")}
        </div>
      )}
    </>
  );
}

export default function Shell(p: ShellProps) {
  const t: Translate = (en, ar) => (p.lang === "ar" ? ar : en);
  useEffect(() => {
    document.documentElement.lang = p.lang;
    document.documentElement.dir = p.lang === "ar" ? "rtl" : "ltr";
  }, [p.lang]);
  // Register shortcuts run against the same render as the visible cart.
  useLayoutEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        p.busy ||
        p.dialogOpen ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector('[role="dialog"], dialog[open]')
      )
        return;
      const typing = document.activeElement?.matches(
        'input, textarea, select, [contenteditable="true"]'
      );
      if (event.key === "F2" || (event.key === "/" && !typing)) {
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
      if (event.key === "?" && !typing) {
        event.preventDefault();
        p.onAction("help");
        return;
      }
      if (p.page !== "pos") return;
      const actions: Record<string, ShellAction> = {
        F4: "customer",
        F8: "hold",
        F9: "pay",
      };
      const action =
        event.key === "Enter" && (event.ctrlKey || event.metaKey)
          ? "pay"
          : actions[event.key];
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
      : p.page === "payments"
      ? t("Payments", "المدفوعات")
      : t("Invoices", "الفواتير");
  return (
    <div class={"app-shell dense-register density-" + p.preferences.density}>
      <Sidebar p={p} t={t} />
      <main class="main-shell">
        <div class="workspace retail-workspace">
          {p.page === "pos" ? (
            <Register p={p} t={t} format={format} />
          ) : (
            <>
              <div class="secondary-toolbar">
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
                  class="toolbar-demo"
                  onClick={() => p.onAction("session")}
                >
                  {p.sessionLabel}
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
