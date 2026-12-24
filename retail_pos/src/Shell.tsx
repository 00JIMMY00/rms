import { createContext, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { type CartLayout, type SavedView } from "./cartLayout";
import { Rail } from "./pos/Rail";
import { Register, type RegisterTool } from "./pos/Register";
import { type PurchasingList } from "./routes";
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
export interface HeldOrder extends Choice {
  status: string;
  total?: number;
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
  sidebar?: "open" | "closed";
}
export interface ShellProps {
  returnMode?: boolean;
  /** Set while returning one sale; receiptless returns leave it empty. */
  returnInvoice?: string;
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
  orders: HeldOrder[];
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
  shiftOpen: boolean;
  /** One-tap checkout for the exact total. */
  quickPay?: { method: string; action: CheckoutAction };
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
  onAdd(product: ShellProduct, qty?: number): void;
  canScan: boolean;
  loadingScanner: boolean;
  onScan(code:string, fallback?:ShellProduct, times?:number):string|undefined;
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

/** Opens the cart column editor from any screen. */
export const LayoutStudioContext = createContext<() => void>(() => {});

export default function Shell(p: ShellProps) {
  const t: Translate = (en, ar) => (p.lang === "ar" ? ar : en);
  const latest = useRef(p);
  const [tool, setTool] = useState<RegisterTool>();
  useEffect(() => { if (p.page !== "pos") setTool(undefined); }, [p.page]);
  function openTool(next: RegisterTool) {
    if (p.page !== "pos") p.onPage("pos");
    requestAnimationFrame(() => setTool(next));
  }
  useEffect(() => {
    document.documentElement.lang = p.lang;
    document.documentElement.dir = p.lang === "ar" ? "rtl" : "ltr";
  }, [p.lang]);
  // Register shortcuts run against the same render as the visible cart.
  useLayoutEffect(() => {
    latest.current = p;
    // Finish an open quantity or note edit before an action reads the cart.
    function afterCartEdit(run: () => void) {
      const editing = document.activeElement;
      if (editing instanceof HTMLInputElement && editing.closest(".sale-panel, .item-inspector")) {
        editing.blur();
        queueMicrotask(run);
      } else run();
    }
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
        afterCartEdit(() => latest.current.onFastCheckout(direct));
        return;
      }
      // The purchasing register handles its own search and checkout shortcuts.
      if (p.page === "documents" && document.querySelector(".pr-entry:not([hidden]) .pr-register, .pr-readonly")) return;
      if (key === keys.commands || key === keys.layout) {
        event.preventDefault();
        openTool(key === keys.commands ? "commands" : "layout");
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
        afterCartEdit(() => {
          const next = latest.current;
          if (!next.busy && next.allowed?.[action] !== false && (action === "customer" || next.lines.length))
            next.onAction(action);
        });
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
  return (
    <div class={"app-shell dense-register future-register rx-shell density-" + p.preferences.density} data-theme={p.preferences.theme || "day"}>
      <Rail p={p} t={t} />
      {p.page === "pos" ? (
        <main class="rx-main"><Register p={p} t={t} format={format} tool={tool} onTool={setTool} /></main>
      ) : (
        <main class="rx-main main-shell">
          <div class="workspace retail-workspace">
            <LayoutStudioContext.Provider value={() => openTool("layout")}>{p.children}</LayoutStudioContext.Provider>
          </div>
          {/* Each screen puts its one main action here. See TransactionHeading. */}
          <footer class="rx-do" id="main-action" />
        </main>
      )}
    </div>
  );
}
