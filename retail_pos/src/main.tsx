import type { ReturnContext } from "./SecondaryReturn";
import { RetailApproval, type ApprovalStep, type Delivery, type Prompt, type Proof } from "./RetailApproval";
import { CreateRetailItem } from "./CreateRetailItem";
import { PriceEditor } from "./PriceEditor";
import { LoyaltyCheckout, type LoyaltyOffer } from "./LoyaltyCheckout";
import { render, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { purchasingList, registerPath, useRegisterRoute, shortInvoice } from "./routes";
import Shell, { type Page, type ShellAction, type ShellProduct } from "./Shell";
import { readCatalog, writeCatalog, ScanCatalog, type ScanSnapshot } from "./scanCatalog";
import { printScope, rpc, RpcError, SavedInvoiceConflict } from "./api";
import { restoreLayoutPreferences } from "./cartLayout";
import {
  loadAnnotations,
  addLine,
  roundPayable,
  getConfig,
  makeLine,
  saveAnnotations,
  type CartLine,
  type OrderDraft,
  type ProductConfig,
} from "./orders";
import {
  DiscountDialog,
  MetadataDialog,
  OrderModal,
  ProductDialog,
} from "./OrderDialogs";
import { lazy, Suspense } from "preact/compat";
import { CustomerDialog } from "./CustomerDialog";
import { SessionDialog, Settings, Shortcuts } from "./RegisterTools";
import {
  bootstrap,
  defaults,
  newDraft,
  readJSON,
  translate,
  writeJSON,
  type Held,
  type Lang,
  type Product,
  type Workstation,
} from "./register";
import { Icon } from "./Icon";
import { ReceiptDialog } from "./ReceiptDialog";
import { ShortcutContext, restoreShortcuts, type CheckoutAction, type CheckoutShortcuts } from "./shortcuts";
import { BatchActions, ItemInspector, RemovalToast, restoreLines, type RemovedLines } from "./CartInspector";
import "./legacy.css";
import "./pos/pos.css";
import "./pos/dialogs.css";
import "./pos/screens.css";

const CameraScan = lazy(()=>import("./CameraScan"));
const InvoiceDetails = lazy(() => import("./InvoiceDetails"));
const RetailDocuments = lazy(() => import("./RetailDocuments"));
const Secondary = lazy(() => import("./Secondary"));
const ReturnDialog = lazy(() => import("./SecondaryReturn"));

const root = document.getElementById("app")!;
const userKey = "rms-retail:" + root.dataset.user;
const shortcutsKey = userKey + ":checkout-shortcuts";
const cacheKey = (ws: Workstation) => userKey + ":invoice-draft:" + ws.boot.session?.name;
const printedSlipKey = (cart: OrderDraft) => `${userKey}:checkout-slip:${cart.client_id}`;
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const invoiceApi = "rms.api.retail_invoice.";
async function loadInvoice(name: string) {
  const invoice = await rpc<OrderDraft>(invoiceApi+"load",{name});
  const fields = loadAnnotations(name);
  return {...invoice, lines:invoice.lines.map(line=>({...line,customFields:fields[line.key]}))};
}
type PriceQuote = {loyalty?:LoyaltyOffer;total:number;subtotal:number;tax:number;discount:number;currency:string;base_currency:string;
  conversion_rate:number;quote_hash:string;price_list:string;lines:{key:string;rate:number;rules:string[];price_list:string}[]};
type CheckoutPayment = { mode_of_payment: string; amount: number };
type ReceiptJob = { name: string; status: string; error?: string };
type CheckoutResult = { pos_invoice: string; print_job?: ReceiptJob; local_receipt?: LocalSlip; auto_local_receipt?: boolean };
type QueuedCheckout = { name: string; status: string; pos_invoice: string | null; error?: string; job: ReceiptJob };
type BrowserReceipt = { quote: PriceQuote; due: number; token: string; already_saved?: boolean; fast_payment?: boolean; unquoted?: boolean; html?: string; local_receipt?: LocalSlip };
type PreparedReceipt = BrowserReceipt | { checkout: QueuedCheckout };
type PendingSale = {
  cart: OrderDraft;
  tender: string;
  queuedAt?: number;
  expectedQuote?: string;
  expectedTotal?: number;
  error?: string;
  existingInvoice?: string;
  serverQueued?: boolean;
  dismissed?: boolean;
};
type RegisterCache = { draft: OrderDraft; pendingSales: PendingSale[] };
const quoteOrder = (draft: OrderDraft, customer=draft.customer) =>
  rpc<PriceQuote>(invoiceApi+"quote",{cart:{...draft,customer}});
function submitCheckout(cart: OrderDraft, prices: PriceQuote | undefined, total: number,
  payments: CheckoutPayment[], onAccount?: boolean, printReceipt?: boolean) {
  return rpc<CheckoutResult>(invoiceApi + "save", {
    cart, payments, on_account: onAccount, expected_total: total,
    expected_currency: prices?.currency, expected_rate: prices?.conversion_rate,
    expected_quote: prices?.quote_hash, print_receipt: printReceipt,
  });
}
type Stage = "pay" | "hold" | "switch";
type Dialog = ShellAction | "metadata" | "product" | "receipt" | "reload" | "returnPayment" | "editPrice" | "createItem" | "retailApproval" | "invoiceReturn" | null;

function App() {
  const [lang, language] = useState<Lang>(
    () =>
      readJSON("localStorage", userKey + ":language") ||
      (document.documentElement.lang === "ar" ? "ar" : "en")
  );
  const t = translate(lang);
  const [prefs, preferences] = useState(() => {
    const saved = readJSON<typeof defaults>("localStorage", userKey + ":layout");
    return restoreLayoutPreferences({
      ...defaults,
      density: matchMedia("(pointer: coarse)").matches ? "comfortable" : defaults.density,
      ...saved,
      columns: { ...defaults.columns, ...saved?.columns },
    });
  });
  const [layoutSaved, markLayoutSaved] = useState(true);
  const [shortcuts, setShortcuts] = useState(() => restoreShortcuts(readJSON("localStorage", shortcutsKey)));
  const [shortcutsSaved, markShortcutsSaved] = useState(true);
  function changeShortcuts(keys: CheckoutShortcuts) {
    markShortcutsSaved(writeJSON("localStorage", shortcutsKey, keys));
    setShortcuts(keys);
  }
  const [draftSaved, markDraftSaved] = useState(true);
  const [ws, station] = useState<Workstation>();
  const [draft, setDraft] = useState<OrderDraft>();
  const route = useRegisterRoute();
  const page = route.page;
  const navigate = (next: Page) => route.go(registerPath(next));
  const [dialog, show] = useState<Dialog>(null);
  const [approvalStep, setApprovalStep] = useState<ApprovalStep>();
  const [myPassword, setMyPassword] = useState("");
  useEffect(() => { if (dialog !== "profile") setMyPassword(""); }, [dialog]);
  useEffect(() => { if (dialog !== "retailApproval") setApprovalStep(undefined); }, [dialog]);
  const [returnQuote, setReturnQuote] = useState<{amount:number; methods:string[];currency:string;conversion_rate:number;quote_hash:string}>();
  const [sellingLists, setSellingLists] = useState<{name:string; currency:string}[]>();
  const [listError, setListError] = useState("");
  const [listRevision, retryLists] = useState(0);
  const [refundMethod, setRefundMethod] = useState("");
  const [busy, working] = useState(false);
  const guard = useRef(false);
  const [scanCatalog, setScanCatalog] = useState<ScanCatalog>();
  const [fatal, fail] = useState("");
  const [notice, inform] = useState("");
  const [registerError, showError] = useState<string | SavedInvoiceConflict>("");
  function savedInvoiceMessage(invoice: string) {
    return t(`Invoice ${invoice} is already saved. This checkout was stopped.`,
      `الفاتورة ${invoice} محفوظة بالفعل. تم إيقاف محاولة الدفع الحالية.`);
  }
  const error = registerError instanceof SavedInvoiceConflict
    ? savedInvoiceMessage(registerError.invoice) : errorMessage(registerError);
  const [reviewInvoice, setReviewInvoice] = useState<{invoice: string; message?: string}>();
  const [catalogRevision,refreshCatalog] = useState(0);
  const [products, setProducts] = useState<Product[]>([]);
  const [catalogError, catalogFail] = useState("");
  const [revision, refresh] = useState(0);
  const stockRefresh = useRef<ReturnType<typeof setTimeout>>();
  function refreshAfterSale() {
    if (stockRefresh.current !== undefined) return;
    stockRefresh.current = setTimeout(() => {
      stockRefresh.current = undefined;
      refreshCatalog(value => value + 1);
    }, 30000);
  }
  useEffect(() => () => clearTimeout(stockRefresh.current), []);
  const [catalogReady, catalogLoaded] = useState("");
  const [config, configure] = useState<ProductConfig>();
  const [inspectedId, inspect] = useState("");
  const [selected, select] = useState<string[]>([]);
  const [removed, setRemoved] = useState<RemovedLines>();
  const [editingKey, setEditingKey] = useState("");
  const [next, nextAction] = useState<Stage>();
  const target = useRef("");
  const [receipt, setReceipt] = useState<{ invoice: string; order: string; slip?: LocalSlip }>();
  const [browserReceipt, setBrowserReceipt] = useState<{
    token: string; html: string; done: () => void; fail: (error: Error) => void;
  }>();
  const [browserPrintOpened, setBrowserPrintOpened] = useState(false);
  const [browserPrintRequest, setBrowserPrintRequest] = useState<{proceed: () => void}>();
  const [parallelCheckout, setParallelCheckout] = useState(false);
  const [scanReset, resetScanner] = useState(0);
  const [savingWithoutPrint, setSavingWithoutPrint] = useState(false);
  const [pendingSales, setPendingSales] = useState<PendingSale[]>([]);
  const saleQueue = useRef(pendingSales);
  const savingSale = useRef(false);
  const nextSale = pendingSales.find(sale => !sale.error);
  const failedSale = pendingSales.find(sale => sale.error && !sale.dismissed);
  const existingInvoice = failedSale?.existingInvoice;
  const hasDismissedSales = pendingSales.some(sale => sale.dismissed);
  const [warningDismissed, setWarningDismissed] = useState(false);
  function updateSaleQueue(sales: PendingSale[]) {
    saleQueue.current = sales;
    setPendingSales(sales);
  }
  function showSaleWarnings() {
    updateSaleQueue(saleQueue.current.map(sale => sale.dismissed ? {...sale, dismissed: false} : sale));
  }
  function dismissSaleWarning(failed: PendingSale) {
    const sales = saleQueue.current;
    updateSaleQueue(failed.existingInvoice ? sales.filter(sale => sale !== failed)
      : sales.map(sale => sale === failed ? {...sale, dismissed: true} : sale));
  }
  const checkoutNoticeId = useRef(0);
  const [quote, setQuote] = useState<PriceQuote & {draft:OrderDraft}>();
  const pendingQuote = useRef<{ draft: OrderDraft; request: Promise<PriceQuote> }>();
  function quoteCurrentCart(cart: OrderDraft) {
    if (pendingQuote.current?.draft === cart) return pendingQuote.current.request;
    const request = quoteOrder(cart).finally(() => {
      if (pendingQuote.current?.request === request) pendingQuote.current = undefined;
    });
    pendingQuote.current = { draft: cart, request };
    return request;
  }
  const [quoteError, pricingError] = useState("");
  const session = ws?.boot.session,
    open = session?.status === "Open";
  const kind = ws?.boot.order_types?.find((k) => k.name === draft?.order_type);
  // Selling needs a shift, so the register holds the opening dialog until there is one.
  const mustOpenShift = page === "pos" && !!ws?.boot.store && !session && !!ws.boot.permissions.can_checkout;
  useEffect(() => {
    if (mustOpenShift && !dialog) show("session");
  }, [mustOpenShift, dialog]);
  const storeProblem = !ws?.boot.store
    ? t(
        "No store is available to this cashier. Assign a local store in RMS to start selling.",
        "لا يوجد فرع متاح لهذا الكاشير. اربط المستخدم بفرع محلي في RMS لبدء البيع."
      )
    : !draft?.brand || !draft.order_type
    ? t("Configure a brand and order type for this store.", "اضبط البراند ونوع الطلب لهذا الفرع.")
    : "";
  const missing = storeProblem || ws?.profileError || ws?.ordersError || catalogError || quoteError;
  useEffect(() => setWarningDismissed(false), [missing]);

  const permitted = ws?.boot.permissions || {};
  const canLoadScans = !!open && !!permitted.can_checkout && !!ws?.profile;
  const catalogKey = JSON.stringify([root.dataset.user, session?.name, ws?.profile?.pos_profile, draft?.store,
    draft?.brand, draft?.order_type, !!draft?.receiptlessReturn, canLoadScans]);
  const localCatalog = catalogReady === catalogKey ? scanCatalog : undefined;
  const store = ws?.boot.store?.name || "";
  const currency = ws?.profile?.currency || ws?.boot.currency || "";
  const localUSB = !!ws?.profile?.workstation_usb || window.rmsLocalPrint?.enabled();
  // Let QZ connect and verify the queue while the cashier fills the cart.
  useEffect(() => {
    if (open && localUSB && draft?.lines.length) void window.rmsLocalPrint?.warm();
  }, [open, localUSB, draft?.client_id, draft?.lines.length]);
  useEffect(() => {
    if (!store || !open || !localUSB) return;
    let active = true;
    void window.rmsLocalPrint.resume(printScope(store)).catch(error => {
      if (active) showError(errorMessage(error));
    });
    return () => { active = false; };
  }, [store, open, localUSB]);

  useEffect(() => {
    if (!store || dialog !== "context" || !open || !permitted.can_checkout) return;
    let active = true;
    setSellingLists(undefined);
    setListError("");
    rpc<{name:string; currency:string}[]>("rms.api.retail_pricing.selling_lists", {store})
      .then(rows => { if (active) setSellingLists(rows); })
      .catch(error => { if (active) setListError(errorMessage(error)); });
    return () => { active = false; };
  }, [dialog, store, open, permitted.can_checkout, listRevision]);

  const scope = JSON.stringify([session?.name, draft?.name || draft?.client_id, draft?.modified]);
  const inspectedIndex = draft?.lines.findIndex((row) => row.key === inspectedId) ?? -1;
  const inspected = draft?.lines[inspectedIndex];
  const selectedSet = new Set(selected);
  const selectedRows = draft?.lines.filter((row) => selectedSet.has(row.key)) || [];
  useEffect(() => {
    setRemoved(undefined);
    select([]);
    inspect("");
  }, [scope]);
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(undefined), 9000);
    return () => clearTimeout(timer);
  }, [removed]);
  useLayoutEffect(() => {
    if (!removed || removed.scope !== scope || !open || page !== "pos" || dialog || busy || !permitted.can_checkout) return;
    function onKey(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable=true],[role=dialog],dialog")) return;
      event.preventDefault();
      undoRemoval();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [removed, scope, open, page, dialog, busy, permitted.can_checkout]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    writeJSON("localStorage", userKey + ":language", lang);
  }, [lang]);
  useLayoutEffect(() => {
    markLayoutSaved(writeJSON("localStorage", userKey + ":layout", prefs));
  }, [prefs]);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => inform(""), 4000);
    return () => clearTimeout(id);
  }, [notice]);
  useLayoutEffect(() => {
    markDraftSaved(!ws?.boot.session || !draft || writeJSON("sessionStorage", cacheKey(ws), {draft, pendingSales}));
  }, [ws?.boot.session?.name, draft, pendingSales]);
  const start = async (selectedStore?: string, restore = true) => {
    const data = await bootstrap(selectedStore);
    if (saleQueue.current.length && restore && data.boot.session?.name === session?.name) {
      station(data);
      showError("");
      return;
    }
    let cart = newDraft(data);
    let sales: PendingSale[] = [];
    if (restore && data.boot.session) {
      const stored = readJSON<OrderDraft | RegisterCache>("sessionStorage", cacheKey(data));
      const cache = stored && "pendingSales" in stored ? stored : {draft: stored, pendingSales: []};
      const cached = cache.draft;
      sales = cache.pendingSales;
      if (
        cached?.store === cart.store &&
        Array.isArray(cached.lines) &&
        data.boot.brands?.some((b) => b.name === cached.brand) &&
        data.boot.order_types?.some((k) => k.name === cached.order_type)
      ) {
        if (!cached.name && cached.client_id) cart = cached;
        else if (cached.name) {
          if (data.held.some(row => row.name === cached.name)) cart = cached;
        }
      }
    }
    station(data);
    setDraft(cart);
    updateSaleQueue(sales);
    fail("");
    showError("");
    show(data.boot.store && !data.boot.session ? "session" : null);
    if (data.boot.session?.status === "Closing") show("session");
  };
  const initialize = () => {
    fail("");
    void start().catch((e) => fail(errorMessage(e)));
  };
  useEffect(initialize, []);
  useEffect(() => {
    let active = true;
    let fresh = false;
    catalogFail("");
    const sameContext = catalogReady === catalogKey;
    if (!sameContext) {
      setProducts([]);
      setScanCatalog(undefined);
      catalogLoaded("");
    }
    function install(snapshot: ScanSnapshot) {
      const index = new ScanCatalog(snapshot);
      setProducts(index.menu);
      setScanCatalog(index);
      catalogLoaded(catalogKey);
    }
    if (draft?.store && draft.brand && draft.order_type) {
      const args = {store: draft.store, brand: draft.brand, order_type: draft.order_type};
      if (canLoadScans) {
        if (!sameContext) void readCatalog(catalogKey).then(snapshot => {
          if (active && !fresh && snapshot) install(snapshot);
        }).catch(() => { /* Browser storage is optional for the current session. */ });
        void rpc<ScanSnapshot>("rms.api.retail_register.scan_catalog", {...args, returning: Number(!!draft.receiptlessReturn)})
          .then(snapshot => {
            if (!active) return;
            fresh = true;
            install(snapshot);
            void writeCatalog(catalogKey, snapshot).catch(() => {
              if (active) catalogFail(t("Scanning is ready. The browser could not store the catalog for reload.",
                "المسح جاهز. تعذر حفظ دليل الأصناف في المتصفح لإعادة التحميل."));
            });
          }).catch(e => {
            if (!active) return;
            if (e instanceof RpcError && e.status >= 400 && e.status < 500 && e.status !== 429) {
              fresh = true;
              setScanCatalog(undefined);
              setProducts([]);
              catalogLoaded("");
            }
            catalogFail(errorMessage(e));
          });
      } else {
        void rpc<Product[]>("rms.api.retail_register.catalog", args).then(rows => {
          if (active) { setProducts(rows); catalogLoaded(catalogKey); }
        }).catch(e => { if (active) catalogFail(errorMessage(e)); });
      }
    }
    return () => { active = false; };
  }, [catalogKey, catalogRevision, revision]);

  useEffect(() => {
    let active = true;
    pricingError("");
    if (
      !draft?.lines.length ||
      // An invoice return is priced by its source sale, not by today's price list.
      draft.returnAgainst ||
      !open ||
      savingWithoutPrint ||
      dialog === "pay"
    )
      return;
    const timer = setTimeout(() => {
      quoteCurrentCart(draft)
        .then((amounts) => {
          if (active) setQuote({ draft, ...amounts });
        })
        .catch((e) => {
          if (active) pricingError(errorMessage(e));
        });
    }, 350);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [draft, open, dialog === "pay", savingWithoutPrint]);

  useEffect(() => {
    if (!open || !ws?.profile || !nextSale || savingSale.current) return;
    savingSale.current = true;
    void processSale(nextSale);
  }, [open, session?.name, ws?.profile, pendingSales]);

  async function run(fn: () => Promise<void>) {
    if (guard.current) return;
    guard.current = true;
    working(true);
    showError("");
    try {
      await fn();
    } catch (e) {
      showError(e instanceof SavedInvoiceConflict ? e : errorMessage(e));
      if (e instanceof SavedInvoiceConflict) setReviewInvoice({invoice: e.invoice, message: savedInvoiceMessage(e.invoice)});
    } finally {
      guard.current = false;
      working(false);
    }
  }
  const held = async () => {
    if (!session || !permitted.can_view_open_orders) return;
    const list = await rpc<Held[]>(invoiceApi+"held", { session_name: session.name });
    station((prev) => (prev?.boot.session?.name === session.name ? { ...prev, held: list } : prev));
  };
  useEffect(() => {
    const update = () => {
      if (document.visibilityState === "visible" && !guard.current)
        void held().catch((e) => showError(errorMessage(e)));
    };
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [session?.name, permitted.can_view_open_orders]);

  function reset() {
    if (ws) setDraft(newDraft(ws, draft));
    show(null);
    nextAction(undefined);
    showError("");
  }
  function setLines(update: (lines: CartLine[]) => CartLine[]) {
    setDraft(
      (prev) =>
        prev && {
          ...prev,
          lines: update(prev.lines),
          subtotal: undefined,
          grand_total: undefined,
          tax_total: undefined,
        }
    );
  }
  function editable(row: CartLine) {
    return !!draft && !!open && !!permitted.can_checkout && !guard.current && !row.locked;
  }
  function removeRowsAfterClear() {
    if (!draft || draft.name || !open || !permitted.can_checkout) return;
    setRemoved({ scope, rows: draft.lines.map((line, index) => ({line, index})) });
    setLines(() => []);
    select([]);
    inspect("");
    show(null);
  }
  function removeRows(rows: CartLine[]) {
    if (!draft || !rows.length || !rows.every(editable)) return;
    if (draft.name && rows.length === draft.lines.length) {
      if (permitted.can_cancel_orders) show("clear");
      else showError(t("This saved order must keep at least one item.", "يجب إبقاء صنف واحد على الأقل في الطلب المحفوظ."));
      return;
    }
    const keys = new Set(rows.map((row) => row.key));
    setRemoved({ scope, rows: draft.lines.flatMap((line, index) => keys.has(line.key) ? [{ line, index }] : []) });
    setLines((lines) => lines.filter((row) => !keys.has(row.key)));
    select((previous) => previous.filter((id) => !keys.has(id)));
    if (keys.has(inspectedId)) inspect("");
  }
  function undoRemoval() {
    if (!removed || removed.scope !== scope || !removed.rows.every(({line}) => editable(line))) return;
    setLines((lines) => restoreLines(lines, removed.rows));
    setRemoved(undefined);
  }
  function add(line: CartLine) {
    if (line.serial && draft?.lines.some(row=>row.serial===line.serial && row.key!==editingKey)) {
      showError(t("Serial already in cart.", "الرقم المسلسل موجود في السلة.")); return;
    }
    if (editingKey) {
      const current = draft?.lines.find((row) => row.key === editingKey);
      if (!current || !editable(current)) return;
      setLines((lines) => lines.map((row) => row.key === editingKey ? {
        ...line, key:row.key, order_item_name:row.order_item_name, customFields:row.customFields,
      } : row));
      setEditingKey("");
    } else {
      setLines((lines) => addLine(lines, line));
    }
    show(null);
  }
  function editOptions(row: CartLine, variant: boolean) {
    if (!draft || !editable(row)) return;
    void run(async () => {
      configure(await getConfig((variant && row.option_parent) || row.product, draft,row.uom,row.batch));
      setEditingKey(row.key);
      show("product");
    });
  }
  function invoiceOnly() {
    inform(t("Only this invoice’s items can be returned. Exit the return to sell.",
      "يمكن إرجاع أصناف هذه الفاتورة فقط. أنهِ الإرجاع للبيع."));
  }
  async function returnFromInvoice(invoice: string) {
    if (!ws || !draft || !store) return;
    if (draft.returnAgainst !== invoice && (draft.name || (draft.lines.length && !draft.returnAgainst))) {
      navigate("pos");
      inform(t("Finish or hold the current sale before starting a return.", "أكمل البيع الحالي أو علّقه قبل بدء المرتجع."));
      return;
    }
    await run(async () => {
      const context = await rpc<ReturnContext>("rms.api.retail_activity.return_context", {store, invoice_name: invoice});
      if (!context.lines.length)
        throw new Error(t("This invoice has no returnable items.", "لا تحتوي هذه الفاتورة على أصناف متاحة للإرجاع."));
      setDraft({
        ...newDraft(ws, draft),
        customer: context.customer || "",
        returnAgainst: invoice,
        returnRatio: context.refund_ratio,
        lines: context.lines.map(row => ({
          key: row.name, product: row.item_code, itemCode: row.item_code, title: row.title, price: Number(row.rate),
          qty: row.qty, maxQty: row.qty, uom: row.uom, warehouse: row.warehouse, whole: row.must_be_whole_number,
          batch: row.batches?.join(", "), serial: row.serials?.join(", "), modifiers: [],
        })),
      });
      navigate("pos");
    });
  }
  function scanCode(code: string, fallback?: ShellProduct, times = 1) {
    if (draft?.returnAgainst) { invoiceOnly(); return; }
    if (!localCatalog || !draft || !open || guard.current || !permitted.can_checkout) return;
    try {
      const scanned = localCatalog.scan(code, t, fallback?.name);
      if (times !== 1 && (scanned.serial || scanned.priceLabel))
        throw new Error(t("Scan this item once for each unit.", "امسح هذا الصنف مرة لكل قطعة."));
      const config = {...scanned, scanQty: Number(((scanned.scanQty ?? 1) * times).toFixed(6))};
      if (config.serial && draft.lines.some(row => row.serial === config.serial))
        throw new Error(t("Serial already in cart.", "الرقم المسلسل موجود في السلة."));
      setEditingKey("");
      if (config.has_options || config.modifier_groups.length || (config.has_batch && !config.batch) ||
          (config.has_serial && !config.serial)) {
        configure(config);
        show("product");
        return;
      }
      const line = makeLine(config, undefined, [], config.scanQty);
      setLines(lines => addLine(lines, line));
      return config.title;
    } catch (e) {
      const message = code + " · " + errorMessage(e);
      showError(previous => previous ? previous + " · " + message : message);
    }
  }
  function useProduct(product: ShellProduct, qty = 1) {
    if (draft?.returnAgainst) { invoiceOnly(); return; }
    if (!draft || !open || !ws?.profile) {
      show("session");
      return;
    }
    if (guard.current || catalogReady !== catalogKey || !permitted.can_checkout) return;
    void run(async () => { await addCatalogProduct(product, draft, qty); });
  }
  async function addCatalogProduct(product: ShellProduct, cart: OrderDraft, qty: number) {
    setEditingKey("");
    const row = product as Product;
    if (row.price == null && !row.has_options) {
      throw new Error(t("This item has no selling price.", "لم يُحدد سعر بيع لهذا الصنف."));
    }
    if (row.has_options || row.has_modifiers || row.has_serial || row.has_batch) {
      const config = localCatalog ? localCatalog.config(row.name) : await getConfig(row.name, cart);
      configure({...config, scanQty: qty});
      show("product");
    } else {
      const line = makeLine({ ...row, uom: row.uom || "", has_options: false, options: [], modifier_groups: [] }, undefined, [], qty);
      setLines((lines) => addLine(lines, line));
      return row.title;
    }
  }
  function quantity(id: string, qty: number) {
    if (guard.current || !open || !permitted.can_checkout || !Number.isFinite(qty) || qty < 0) return;
    const row = draft?.lines.find((r) => r.key === id);
    if (!row || !editable(row) || (row.whole && !Number.isInteger(qty))) return;
    if (row.maxQty !== undefined && qty > row.maxQty) {
      showError(t("No more of this item can be returned from this invoice.", "لا يمكن إرجاع كمية أكبر من هذا الصنف من هذه الفاتورة."));
      return;
    }
    if (row.priceLabel && qty > 0) {
      showError(t("Scan another price label to add weight.", "امسح ملصق سعر آخر لإضافة وزن."));
      return;
    }
    if (row.serial && qty > 0 && qty * (row.factor || 1) !== 1) {
      showError(t("Scan each serial as a separate item.", "امسح كل رقم مسلسل كصنف مستقل.")); return;
    }
    if (qty === 0) removeRows([row]);
    else setLines((lines) => lines.map((line) => line.key === id ? { ...line, qty } : line));
  }
  async function resume(name: string) {
    const current = await loadInvoice(name);
    if (["Paid", "Cancelled"].includes(current.status || ""))
      throw new Error(t("This order has already closed.", "تم إقفال هذا الطلب."));
    const {stock_warning,...cart} = current;
    setDraft(cart);
    show(null);
    if(stock_warning) showError(stock_warning);
  }
  async function reviewDiscount(order: OrderDraft, ready: (cart: OrderDraft) => Promise<void>) {
    if (!order.pendingDiscount?.value) { await ready(order.discountApproval ? {...order, discountApproval: undefined} : order); return; }
    const review = (proof?: Proof) => rpc<Prompt | Delivery | {approval: string | null}>(
      invoiceApi + "review_discount", {cart: order, approval: proof});
    const result = await review();
    const proceed = async (approval: string | null) => {
      const approved = {...order, discountApproval: approval || undefined};
      setDraft(approved);
      await ready(approved);
    };
    if ("approval" in result) { await proceed(result.approval); return; }
    if ("requires_manager_authorization" in result) {
      setApprovalStep({prompt: result, title: t("Authorize discount", "اعتماد الخصم"), submit: async proof => {
        const response = await review(proof);
        if ("delivered_to" in response) return response;
        if ("approval" in response) {
          show(null);
          await run(() => proceed(response.approval));
        }
      }});
      show("retailApproval");
    }
  }
  async function perform(action: Stage, order: OrderDraft) {
    await reviewDiscount(order, cart => performReviewed(action, cart));
  }
  async function performReviewed(action: Stage, order: OrderDraft) {
    if (!ws?.profile || !open) {
      show("session");
      return;
    }
    if (order.receiptlessReturn || order.returnAgainst) {
      if (action !== "pay") {
        inform(t("Finish or exit the return first.", "أكمل المرتجع أو اخرج من وضع الإرجاع أولاً."));
        return;
      }
      if (order.returnAgainst) {
        show("invoiceReturn");
        return;
      }
      const quote = await rpc<{amount:number; methods:string[];currency:string;conversion_rate:number;quote_hash:string}>("rms.api.retail_return.preview", {cart:order});
      setReturnQuote(quote);
      setRefundMethod(quote.methods[0] || "");
      show("returnPayment");
      return;
    }
    if (action === "pay") {
      const totals = await quoteOrder(order);
      const priced = {...order, grand_total:totals.total, subtotal:totals.subtotal, tax_total:totals.tax};
      setQuote({...totals,draft:priced});
      setDraft(priced);
      show("pay");
      return;
    }
    const saved = await rpc<OrderDraft>(invoiceApi+"save",{cart:order});
    saveAnnotations(saved.name!, order.lines);
    setDraft(saved);
    await held();
    if (action === "switch") await resume(target.current);
    else {
      reset();
      inform(t("Order held", "تم تعليق الطلب") + " · " + saved.name);
    }
  }
  function action(id: ShellAction) {
    if (guard.current || !ws || !draft) return;
    showError("");
    if (id === "session" && saleQueue.current.some(sale => !sale.existingInvoice && (!sale.error || !sale.serverQueued))) {
      if (hasDismissedSales) showSaleWarnings();
      showError(t("Finish the pending sales before closing the shift.", "أكمل عمليات البيع المعلّقة قبل إغلاق الوردية."));
      return;
    }
    if (
      ["hold", "new", "pay", "clear", "customer", "discount", "note"].includes(id) &&
      !open
    ) {
      show("session");
      return;
    }
    if (id === "new" || id === "pay" || id === "hold") {
      if (draft.lines.length && (id === "new" || id === "hold") && !permitted.can_view_open_orders)
        return;
      if (!draft.lines.length) {
        if (id === "new") {
          reset();
          navigate("pos");
        } else inform(t("Add an item to the cart first.", "أضف صنفًا إلى السلة أولًا."));
        return;
      }
      void run(() => perform(id === "new" ? "hold" : id, draft));
      return;
    }
    if (id === "returnMode") {
      if (!open || draft.name) return;
      if (draft.returnAgainst) {
        reset();
        return;
      }
      setDraft({...draft, receiptlessReturn:!draft.receiptlessReturn});
      if (!draft.receiptlessReturn) inform(t("Select the customer and returned items, then review the return.", "اختر العميل والأصناف المرتجعة ثم راجع المرتجع."));
      return;
    }
    show(id);
  }
  const prices = quote?.draft === draft ? quote : undefined;
  const quotedLines=new Map(prices?.lines?.map(line=>[line.key,line]));
  const saleCurrency=prices?.currency || currency;
  const subtotal =
    prices?.subtotal ?? draft?.subtotal ?? draft?.lines.reduce((s, r) => s + r.qty * r.price, 0) ?? 0;
  const catalogIndex = useMemo(() => new Map(products.map((p) => [p.name, p])), [products]);
  const categories = useMemo(
    () =>
      Array.from(
        new Map(
          products.map((p) => [
            p.product_category,
            {
              name: p.product_category,
              title: (p as Product & { category_title?: string }).category_title || p.product_category,
            },
          ])
        ).values()
      ),
    [products]
  );
  if (!ws || !draft)
    return (
      <main class="retail-loading">
        <section>
          <Icon name="store" size={32} />
          <h1>Shift POS</h1>
          <p role="status">{fatal || t("Opening register…", "جارٍ فتح نقطة البيع…")}</p>
          {fatal && (
            <button class="button primary" onClick={initialize}>
              {t("Retry", "إعادة المحاولة")}
            </button>
          )}
        </section>
      </main>
    );
  const close = () => {
    if (!guard.current) {
      show(null);
      nextAction(undefined);
      showError("");
    }
  };
  const custom = (title: string, body: ComponentChildren) => (
    <OrderModal title={title} onClose={close} busy={busy}>
      <div class="modal-body order-fields">{body}</div>
    </OrderModal>
  );
  const code = draft.name || "";
  // The review dialog shows the exact refund; this follows the sale's own prices.
  const total = draft.returnAgainst ? Number((subtotal * (draft.returnRatio ?? 1)).toFixed(2))
    : prices?.total ?? draft.grand_total ?? subtotal;
  const rounding = ws.boot.brands?.find((b) => b.name === draft.brand)?.pos_rounding_method;
  const payable = draft.returnAgainst ? total : roundPayable(total,rounding);
  const shiftMethods = ws.profile?.payments.filter(method => method.mode_of_payment !== "RMS Reservation Deposit" &&
    session?.payments.some(row => row.mode_of_payment === method.mode_of_payment)) || [];
  const fastTender = open ? (shiftMethods.find(method => method.default) || shiftMethods[0])?.mode_of_payment : undefined;
  const awaitingListPrice = !!draft.price_list && !!draft.lines.length && !prices;

  function dismissAlert(onDismiss: () => void) {
    const label = t("Dismiss warning", "إخفاء التنبيه");
    return <button class="retail-alert-dismiss" type="button" aria-label={label} title={label} onClick={() => {
      onDismiss();
      if (page === "pos" && !dialog && !reviewInvoice) document.querySelector<HTMLInputElement>(".register-search input")?.focus();
    }}><Icon name="x" size={16} /></button>;
  }

  function receiptOutcome(job: ReceiptJob) {
    switch (job.status) {
      case "Print dialog requested": return t("Receipt opened for printing", "تم فتح الإيصال للطباعة");
      case "Submitted":
      case "Sent to printer":
        return t("Receipt submitted · output unverified", "أُرسل الإيصال للطباعة · لم يُتحقق من خروجه");
      case "Printed": return t("Receipt printed", "تمت طباعة الإيصال");
      case "Failed":
      case "Cancelled": return t("Receipt printing failed", "تعذّرت طباعة الإيصال");
      case "Check printer": return t("Check the receipt printer", "تحقق من طابعة الإيصالات");
      default: return t("Receipt printing pending", "طباعة الإيصال قيد الانتظار");
    }
  }
  function checkoutNotice(result: CheckoutResult) {
    const saved = `${t("Invoice saved", "تم حفظ الفاتورة")} · ${result.pos_invoice}`;
    return result.print_job ? `${saved} · ${receiptOutcome(result.print_job)}` : saved;
  }
  async function waitForInvoice(checkout: QueuedCheckout, showProgress = false): Promise<CheckoutResult> {
    if (showProgress) setParallelCheckout(true);
    try {
      const deadline = Date.now() + 45_000;
      let interval = 200;
      while (checkout.status === "Queued" && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, interval));
        try {
          checkout = await rpc<QueuedCheckout>("rms.checkout_queue.status", {name: checkout.name});
        } catch (error) {
          // Fetch rejects with TypeError when the connection drops. The staged checkout remains durable.
          if (!(error instanceof TypeError)) throw error;
        }
        interval = Math.min(interval * 2, 1000);
      }
      if (checkout.pos_invoice) return {pos_invoice: checkout.pos_invoice, print_job: checkout.job};
      const status = checkout.status === "Queued"
        ? t("Invoice save is still pending. Run checkout again to check its status.", "حفظ الفاتورة قيد الانتظار. أعد فتح الدفع للتحقق من حالتها.")
        : checkout.error || t("The invoice could not be saved. Retry checkout.", "تعذّر حفظ الفاتورة. أعد محاولة الدفع.");
      throw new Error(`${status} · ${receiptOutcome(checkout.job)}`);
    } finally {
      if (showProgress) setParallelCheckout(false);
    }
  }
  function confirmBrowserPrint() {
    return new Promise<void>(proceed => setBrowserPrintRequest({proceed}));
  }
  async function printBrowserReceipt(cart: OrderDraft, prepared: BrowserReceipt, confirmed: boolean) {
    const key = printedSlipKey(cart);
    if (prepared.already_saved || readJSON<string>("sessionStorage", key) === prepared.token ||
        readJSON<string>("sessionStorage", userKey + ":checkout-slip") === prepared.token) return;
    const html = prepared.html;
    if (!html) throw new Error(t("Receipt unavailable.", "الإيصال غير متاح."));
    if (!confirmed) await confirmBrowserPrint();
    setBrowserPrintOpened(false);
    await new Promise<void>((done, fail) => setBrowserReceipt({ token: prepared.token, html, done, fail }));
    writeJSON("sessionStorage", key, prepared.token);
  }
  async function printSavedReceipt(result: CheckoutResult, noticeId = ++checkoutNoticeId.current) {
    const report = (text: string) => {
      if (checkoutNoticeId.current === noticeId) inform(text);
    };
    const slip = result.local_receipt;
    if (!slip) {
      report(t("Invoice saved. Open its receipt to print.", "تم حفظ الفاتورة. افتح الإيصال للطباعة."));
      return;
    }
    try {
      const job = await window.rmsLocalPrint.print(printScope(slip.store), slip);
      report(checkoutNotice({...result, print_job: {name: String(job.name), status: job.status}}) +
        (job.error ? " · " + job.error : ""));
    } catch (error) {
      report(t("Invoice saved. Receipt printing failed.", "تم حفظ الفاتورة. تعذّرت الطباعة.") + " " + errorMessage(error));
    }
  }
  async function saveAndPrint(sale: PendingSale, onServerQueued: () => void): Promise<CheckoutResult> {
    const {cart, tender, expectedQuote, expectedTotal} = sale;
    const started = Date.now();
    if (localUSB) void window.rmsLocalPrint?.warm();
    // An earlier USB submission for the same cart must stay on that transport.
    const priorUSB = cart.client_id
      ? await window.rmsLocalPrint?.checkoutAttempt(printScope(cart.store), cart.client_id)
      : undefined;
    // A configured browser queue opens the system dialog as soon as its job is staged.
    const browserDialog = !priorUSB && !localUSB && ws?.profile?.receipt_printer?.channel === "Browser print dialog";
    if (browserDialog) await confirmBrowserPrint();
    const prepared = await rpc<PreparedReceipt>(invoiceApi + "prepare_checkout_receipt", {
      cart, payment_method: tender, expected_quote: expectedQuote, expected_total: expectedTotal, parallel: true,
    }, priorUSB ? true : undefined);
    console.info("RMS F4 receipt", {
      route: "checkout" in prepared ? "server" : prepared.local_receipt ? "workstation" : "browser or saved",
      waitingMs: sale.queuedAt ? started - sale.queuedAt : undefined,
      preparationMs: Date.now() - started,
    });
    if ("checkout" in prepared) {
      onServerQueued();
      return waitForInvoice(prepared.checkout);
    }

    if (prepared.local_receipt || (prepared.already_saved && (prepared.fast_payment ?? localUSB))) {
      let sentJob: ReceiptJob | undefined;
      if (!prepared.already_saved) {
        const slip = prepared.local_receipt;
        if (!slip) throw new Error(t("Could not prepare the USB receipt.", "تعذّر تجهيز إيصال USB."));
        const job = priorUSB?.original === slip.id && (priorUSB.status === "Sent to printer" || priorUSB.status === "Check printer")
          ? priorUSB : await window.rmsLocalPrint.print(printScope(slip.store), slip, "checkout");
        if (job.status !== "Sent to printer") {
          throw new Error(job.status === "Check printer"
            ? t("Check the printer. If the receipt came out, review this cart and save it without printing using ",
                "تحقق من الطابعة. إذا خرج الإيصال، راجع السلة واحفظها دون طباعة باستخدام ") + shortcuts.save
            : job.error || t("The USB receipt could not be sent.", "تعذّر إرسال إيصال USB."));
        }
        sentJob = {name: String(job.name), status: job.status};
      }
      const result = await rpc<CheckoutResult>(invoiceApi + "save", {
        cart, fast_payment_method: tender, print_receipt: false,
        ...(!prepared.unquoted && {
          expected_total: prepared.due, expected_currency: prepared.quote.currency,
          expected_rate: prepared.quote.conversion_rate, expected_quote: prepared.quote.quote_hash,
        }),
      }).catch(error => {
        if (error instanceof SavedInvoiceConflict) throw error;
        if (sentJob) throw new Error(t("Receipt sent. Retry saving this invoice.",
          "أُرسل الإيصال. أعد محاولة حفظ هذه الفاتورة.") + " " + errorMessage(error));
        throw error;
      });
      return sentJob ? {...result, print_job: sentJob} : result;
    }

    await printBrowserReceipt(cart, prepared, browserDialog);
    const payments = prepared.due > 0 ? [{mode_of_payment: tender, amount: prepared.due}] : [];
    return submitCheckout(cart, prepared.quote, prepared.due, payments, undefined, false).catch(error => {
      if (error instanceof SavedInvoiceConflict) throw error;
      if (!prepared.already_saved)
        throw new Error(t("Receipt issued. Invoice save was not confirmed.", "صدر الإيصال ولم يتأكد حفظ الفاتورة.") + " " + errorMessage(error));
      throw error;
    });
  }

  async function processSale(sale: PendingSale) {
    const noticeId = ++checkoutNoticeId.current;
    let failure: string | undefined;
    let existingInvoice: string | undefined;
    let serverQueued = false;
    try {
      const result = await saveAndPrint(sale, () => { serverQueued = true; });
      try { sessionStorage.removeItem(printedSlipKey(sale.cart)); } catch { /* Invoice is already saved. */ }
      station(previous => previous && previous.boot.session?.name === session?.name
        ? {...previous, held: previous.held.filter(row => row.name !== result.pos_invoice)} : previous);
      refreshAfterSale();
      if (checkoutNoticeId.current === noticeId) inform(checkoutNotice(result));
    } catch (error) {
      failure = errorMessage(error) || t("The invoice could not be saved.", "تعذّر حفظ الفاتورة.");
      if (error instanceof SavedInvoiceConflict) existingInvoice = error.invoice;
    } finally {
      savingSale.current = false;
      updateSaleQueue(failure
        ? saleQueue.current.map(row => row === sale ? {...row, error: failure, existingInvoice, serverQueued} : row)
        : saleQueue.current.filter(row => row !== sale));
    }
  }

  async function submitRefund(proof?: Proof): Promise<Delivery | void> {
    if (!returnQuote || !draft) return;
    const result = await rpc<string | CheckoutResult | Delivery | Prompt>("rms.api.retail_return.submit", {
      cart: draft, outcome: "Refund", method: refundMethod, expected_total: returnQuote.amount,
      expected_currency: returnQuote.currency, expected_rate: returnQuote.conversion_rate,
      expected_quote: returnQuote.quote_hash, approval: proof,
    });
    if (typeof result !== "string" && "requires_manager_authorization" in result) {
      setApprovalStep({prompt: result, title: t("Authorize return without invoice", "اعتماد مرتجع بدون فاتورة"), submit: submitRefund});
      show("retailApproval"); return;
    }
    if (typeof result !== "string" && "delivered_to" in result) return result;
    const name = typeof result === "string" ? result : result.pos_invoice;
    reset(); refresh(n => n+1);
    setReceipt({invoice: name, order: name, slip: typeof result === "string" ? undefined : result.local_receipt});
    show("receipt");
    if (typeof result !== "string" && result.auto_local_receipt) await printSavedReceipt(result);
  }
  function changeSaleQueue(cart: OrderDraft, sales: PendingSale[]) {
    if (!ws || !writeJSON("sessionStorage", cacheKey(ws), {draft: cart, pendingSales: sales})) {
      showError(t("The browser could not keep this sale in the checkout queue.", "تعذّر على المتصفح الاحتفاظ بهذه العملية في قائمة انتظار الدفع."));
      return false;
    }
    updateSaleQueue(sales);
    setDraft(cart);
    return true;
  }

  function reviewSale(sale: PendingSale) {
    if (sale.existingInvoice || guard.current || dialog || page !== "pos" || !open || !draft || draft.name || draft.lines.length) return;
    if (changeSaleQueue(sale.cart, saleQueue.current.filter(row => row !== sale))) {
      setQuote(undefined);
      showError("");
      resetScanner(value => value + 1);
    }
  }

  function fastCheckout(shortcut: CheckoutAction) {
    if (!draft || !ws || guard.current || page !== "pos" || dialog || reviewInvoice || !open || !permitted.can_checkout) return;
    if (draft.receiptlessReturn || draft.returnAgainst) {
      inform(t("Review the return in checkout.", "راجع المرتجع من شاشة الدفع."));
      return;
    }
    if (!draft.lines.length) {
      inform(t("Add an item to the cart first.", "أضف صنفًا إلى السلة أولًا."));
      return;
    }
    if (!fastTender) {
      showError(t("No payment method is available for fast checkout.", "لا توجد طريقة دفع متاحة للبيع السريع."));
      return;
    }
    const tender = fastTender;
    const workstation = ws;
    void run(() => reviewDiscount(draft, async cart => {
      if (shortcut === "saveAndPrint") {
        if (!permitted.can_reprint_receipts) {
          showError(t("You don’t have permission to print receipts.", "ليس لديك صلاحية طباعة الإيصالات."));
          return;
        }
        if (saleQueue.current.some(sale => sale.cart.client_id === cart.client_id)) return;
        const sale = {cart, tender, queuedAt: Date.now(), expectedQuote: prices?.quote_hash,
          expectedTotal: prices ? roundPayable(prices.total, rounding) : undefined};
        if (!changeSaleQueue(newDraft(workstation, cart), [...saleQueue.current, sale])) return;
        showError("");
        inform("");
        resetScanner(value => value + 1);
        return;
      }

      ++checkoutNoticeId.current;
      inform("");
      setSavingWithoutPrint(true);
      try {
        const totals = prices || await quoteCurrentCart(cart);
        const due = roundPayable(totals.total, rounding);
        const payments = due > 0 ? [{mode_of_payment: tender, amount: due}] : [];
        const result = await submitCheckout(cart, totals, due, payments, undefined, false).catch(error => {
          setQuote(undefined);
          throw error;
        });
        reset();
        station(previous => previous && { ...previous, held: previous.held.filter(row => row.name !== result.pos_invoice) });
        refreshAfterSale();
        resetScanner(value => value + 1);
        inform(checkoutNotice(result));
      } finally { setSavingWithoutPrint(false); }
    }));
  }
  return (
    <ShortcutContext.Provider value={shortcuts}>
      <Shell
        lang={lang}
        onLanguage={() => language(lang === "en" ? "ar" : "en")}
        page={page}
        onPage={(p) => {
          if (!busy && p !== page) {
            navigate(p);
            showError("");
          }
        }}
        returnMode={draft.receiptlessReturn || !!draft.returnAgainst}
        returnInvoice={draft.returnAgainst && shortInvoice(draft.returnAgainst)}
        canUseDocuments={!!permitted.can_use_retail_documents}
        purchasingOverview={page === "documents" && route.section === "overview"}
        activePurchasingList={page === "documents" && route.section !== "overview" ? purchasingList(route.section) : undefined}
        onPurchasingOverview={() => {
          if (busy) return;
          route.go(registerPath("documents", "overview"));
          showError("");
        }}
        onPurchasingList={(list) => {
          if (busy) return;
          route.go(registerPath("documents", list));
          showError("");
        }}
        canViewInvoices={!!permitted.can_view_sales_history}
        cashier={session?.user_full_name || root.dataset.name || root.dataset.user || ""}
        store={ws.boot.store?.title || ""}
        company={ws.profile?.company}
        companyLogo={ws.profile?.company_logo || undefined}
        currency={saleCurrency}
        catalogCurrency={currency}
        orders={ws.held.filter(row => !pendingSales.some(sale => sale.cart.name === row.name))
          .map(row => ({name: row.name, title: row.name + " · " + row.status, status: row.status, total: row.grand_total}))}
        order={code}
        onOrder={(name) => {
          if (name === code || !name || saleQueue.current.some(sale => sale.cart.name === name)) return;
          target.current = name;
          void run(() => (draft.lines.length ? perform("switch", draft) : resume(name)));
        }}
        customer={draft.customer || t("Choose customer", "اختر العميل")}
        priceList={prices?.price_list || draft.price_list || ws.profile?.selling_price_list || "—"}
        catalogBasePrices={!!draft.price_list}
        awaitingListPrice={awaitingListPrice}
        products={catalogReady === catalogKey ? products : []}
        categories={categories}
        lines={draft.lines.map((row) => ({
          id: row.key,
          product: row.product,
          title: row.invoice_title || row.title,
          qty: row.qty,
          rate: quotedLines.get(row.key)?.rate ?? row.price,
          amount: row.qty * (quotedLines.get(row.key)?.rate ?? row.price),
          uom: row.uom,
          barcode: row.barcode || catalogIndex.get(row.product)?.barcodes?.[0],
          customFields: row.customFields,
          warehouse: row.warehouse || catalogIndex.get(row.product)?.warehouse,
          itemCode: row.itemCode || catalogIndex.get(row.product)?.item_code,
          notes: row.notes,
          whole: row.whole,
          locked: row.locked || !open || !permitted.can_checkout,
          details: [row.batch, row.serial, ...(quotedLines.get(row.key)?.rules || []), ...row.modifiers.map((m) => m.title), row.notes].filter(Boolean).join(" · "),
        }))}
        totals={{
          subtotal,
          discount: draft.returnAgainst ? Math.max(0, Number((subtotal - total).toFixed(2))) : prices?.discount ?? draft.discount_amount ?? 0,
          tax: draft.returnAgainst ? Math.max(0, Number((total - subtotal).toFixed(2))) : prices?.tax ?? draft.tax_total ?? (draft.lines.length ? null : 0),
          total,
          payable,
        }}
        note={draft.order_notes}
        workspaceSaved={layoutSaved && draftSaved}
        shiftActionLabel={
          session?.status === "Closing"
            ? t("Review closing", "مراجعة الإغلاق")
            : open
            ? t("Close shift", "إغلاق الوردية")
            : t("Open shift", "فتح الوردية")
        }
        shiftOpen={open}
        quickPay={open && fastTender && permitted.can_checkout
          ? {method: fastTender, action: permitted.can_reprint_receipts ? "saveAndPrint" : "save"} : undefined}
        busy={busy}
        preferences={prefs}
        onPreferences={preferences}
        dialogOpen={!!dialog || !!reviewInvoice}
        checkoutShortcuts={shortcuts}
        onFastCheckout={fastCheckout}
        onShowSaleWarnings={hasDismissedSales ? showSaleWarnings : undefined}
        scanReset={scanReset}
        onAction={action}
        onAdd={useProduct}
        canScan={!!localCatalog && !busy}
        loadingScanner={canLoadScans && !localCatalog && !catalogError}
        onScan={scanCode}
        onCreateItem={open && ws.profile?.can_create_item && !busy && !draft.returnAgainst ? ()=>show("createItem") : undefined}
        onQuantity={quantity}
        selectedIds={selectedRows.map((row) => row.key)}
        onSelection={select}
        inspectedId={inspected?.key}
        onInspect={draft.returnAgainst ? undefined : (id) => inspect(id)}
        onCustomField={open && permitted.can_checkout ? (id, field, value) => {
          if (guard.current || !open || !permitted.can_checkout) return;
          const lines = draft.lines.map((row) => row.key === id ? { ...row, customFields: { ...row.customFields, [field]: value } } : row);
          if (draft.name) saveAnnotations(draft.name, lines);
          setDraft({ ...draft, lines });
        } : undefined}
        rowInspector={inspected && !draft.returnAgainst && <ItemInspector key={inspected.key} line={{...inspected,priceList:quotedLines.get(inspected.key)?.price_list || inspected.priceList,title:inspected.invoice_title || inspected.title,price:quotedLines.get(inspected.key)?.rate ?? inspected.price}}
          editPrice={permitted.can_maintain_retail_prices && editable(inspected) ? ()=>show("editPrice") : undefined}
          product={catalogIndex.get(inspected.product)} parent={catalogIndex.get(inspected.option_parent || "")}
          lang={lang} currency={saleCurrency} editable={editable(inspected)} index={inspectedIndex} count={draft.lines.length}
          stockUsed={draft.lines.filter((row) => row.product === inspected.product).reduce((sum, row) => sum + row.qty, 0)}
          close={() => inspect("")} move={(step) => inspect(draft.lines[inspectedIndex + step]?.key || "")}
          quantity={(qty) => quantity(inspected.key, qty)}
          note={(notes) => {
            if (editable(inspected)) setDraft({...draft, lines:draft.lines.map((row) => row.key === inspected.key ? {...row, notes} : row)});
          }}
          configure={(variant) => editOptions(inspected, variant)} remove={() => removeRows([inspected])}/>}
        batchActions={selectedRows.length > 0 && <BatchActions lang={lang} count={selectedRows.length}
          allowed={selectedRows.every(editable)} busy={busy} clear={() => select([])} remove={() => removeRows(selectedRows)}
          discount={open && permitted.can_checkout ? () => action("discount") : undefined}/>}
        allowed={{
          discount: permitted.can_checkout && !draft.returnAgainst,
          note: !draft.returnAgainst,
          context: !draft.returnAgainst,
          returnMode: open && !draft.name && permitted.can_checkout,
          hold: !draft.receiptlessReturn && !draft.returnAgainst && permitted.can_checkout && permitted.can_view_open_orders,
          new: !draft.lines.length || permitted.can_view_open_orders,
          clear: (!draft.name || permitted.can_cancel_orders),
          pay: permitted.can_checkout && !awaitingListPrice,
          customer: !draft.returnAgainst,
        }}
      >
        {page === "settings" ? (
          <Settings
            lang={lang}
            prefs={prefs}
            setPrefs={preferences}
            ws={ws}
            context={() => action("context")}
            session={() => action("session")}
            route={route}
            onLanguage={() => language(lang === "en" ? "ar" : "en")}
            onProfile={profile => station(current => current && current.boot.store?.name === store ? {...current, profile} : current)}
          >
            <Shortcuts lang={lang} shortcuts={shortcuts} setShortcuts={changeShortcuts}
              saved={shortcutsSaved} tender={fastTender} />
          </Settings>
        ) : page === "documents" && store && permitted.can_use_retail_documents ? (
          <Suspense fallback={<p role="status">{t("Loading…", "جارٍ التحميل…")}</p>}>
            <RetailDocuments key={store} store={store} open={open} t={t} route={route}/>
          </Suspense>
        ) : page === "invoices" && !permitted.can_view_sales_history ? (
          <p class="secondary-view">{t("You don’t have access to invoice history.", "ليس لديك صلاحية عرض سجل الفواتير.")}</p>
        ) : (page === "invoices" || page === "payments") && store ? (
          <Suspense
            fallback={
              <p class="secondary-view" role="status">
                {t("Loading…", "جارٍ التحميل…")}
              </p>
            }
          >
            <Secondary
              page={page}
              route={route}
              store={store}
              sessionName={session?.name}
              openSession={() => action("session")}
              currency={currency}
              lang={lang}
              permissions={permitted}
              returnInvoice={open && permitted.can_checkout ? name => void returnFromInvoice(name) : undefined}
              startReturn={open && permitted.can_checkout ? () => {
                navigate("pos");
                if (draft.receiptlessReturn) return;
                if (draft.returnAgainst) { reset(); return; }
                if (draft.lines.length || draft.name) {
                  inform(t("Finish or hold the current sale before starting a return.", "أكمل البيع الحالي أو علّقه قبل بدء المرتجع."));
                  return;
                }
                action("returnMode");
              } : undefined}
            />
          </Suspense>
        ) : page === "documents" ? (
          <p class="secondary-view">{storeProblem || t("You don’t have access to purchasing.", "ليس لديك صلاحية المشتريات.")}</p>
        ) : page === "invoices" || page === "payments" ? (
          <p class="secondary-view">{storeProblem}</p>
        ) : null}
      </Shell>
      <div class="app-shell dense-register future-register retail-overlays" data-theme={prefs.theme || "day"}>
      <div class="retail-alerts">
        {failedSale && (
          <div class="retail-alert">
            <div class="retail-alert-body">
              {existingInvoice ? <>
                <span role="alert">{savedInvoiceMessage(existingInvoice)}</span>
                <button type="button" disabled={busy || !!dialog} onClick={() =>
                  setReviewInvoice({invoice: existingInvoice, message: savedInvoiceMessage(existingInvoice)})
                }>{t("View saved invoice", "عرض الفاتورة المحفوظة")}</button>
              </> : <>
                <span role="alert"><strong>{failedSale.cart.name || failedSale.cart.lines[0]?.title}</strong> · {failedSale.error}</span>
                <button type="button" disabled={!open || busy || !!dialog} onClick={() => updateSaleQueue(saleQueue.current.map(sale =>
                  sale === failedSale ? {...sale, error: undefined} : sale))}>{t("Retry sale", "إعادة محاولة البيع")}</button>
                <button type="button" disabled={!open || busy || !!dialog || page !== "pos" || !!draft.name || !!draft.lines.length}
                  onClick={() => reviewSale(failedSale)}>{t("Review cart", "مراجعة السلة")}</button>
              </>}
            </div>
            {dismissAlert(() => dismissSaleWarning(failedSale))}
          </div>
        )}
        {browserPrintRequest && (
          <div class="retail-alert">
            <div class="retail-alert-body">
              <span role="status">{t("Confirm browser printing for this sale.", "أكد طباعة إيصال هذا البيع من المتصفح.")}</span>
              <button type="button" disabled={busy || !!dialog} onClick={() => {
                document.querySelector<HTMLInputElement>(".register-search input")?.focus();
                setBrowserPrintRequest(undefined);
                browserPrintRequest.proceed();
              }}>{t("Print receipt", "طباعة الإيصال")}</button>
            </div>
          </div>
        )}
        {(error || (missing && !warningDismissed && page === "pos")) && (
          <div class="retail-alert">
            <div class="retail-alert-body">
              <span role="alert">{error || missing}</span>
              {registerError instanceof SavedInvoiceConflict && !dialog &&
                <button type="button" onClick={() => setReviewInvoice({invoice: registerError.invoice, message: error})}>{t("View saved invoice", "عرض الفاتورة المحفوظة")}</button>}
              {quoteError && draft.price_list && !dialog && (
                <button type="button" onClick={() => action("context")}>{t("Change price list", "تغيير قائمة الأسعار")}</button>
              )}
              {error && draft.name && !(registerError instanceof SavedInvoiceConflict) && (
                <button type="button" onClick={() => show("reload")}>{t("Reload order", "إعادة تحميل الطلب")}</button>
              )}
              {!error && <button type="button"
                onClick={() => {
                  if (storeProblem || ws.profileError || ws.ordersError) void run(() => start(store));
                  else if (quoteError) setDraft({ ...draft });
                  else refresh((x) => x + 1);
                }}
              >
                {t("Refresh", "تحديث")}
              </button>}
            </div>
            {dismissAlert(() => error ? showError("") : setWarningDismissed(true))}
          </div>
        )}
      </div>
      {removed && removed.scope === scope && page === "pos" && !dialog && !busy && open &&
        <RemovalToast lang={lang} removed={removed} undo={undoRemoval} dismiss={() => setRemoved(undefined)}/>}
      {(parallelCheckout || savingWithoutPrint || (nextSale && !browserPrintRequest) || notice) && (
        <div class="toast" role="status">
          <span>
            <Icon name={parallelCheckout || nextSale || savingWithoutPrint ? "receipt" : "check"} size={15} />
          </span>
          {savingWithoutPrint ? t("Saving invoice…", "جارٍ حفظ الفاتورة…")
            : parallelCheckout || (nextSale && !browserPrintRequest)
              ? t("Printing receipt and saving invoice…", "جارٍ طباعة الإيصال وحفظ الفاتورة…") : notice}
        </div>
      )}
      {dialog === "createItem" && <CreateRetailItem context={draft} lang={lang} onClose={close} onCreated={name=>{refreshCatalog(n=>n+1);close();inform(name);}}/>}
      {dialog === "product" && config && (
        <ProductDialog
          config={config}
          localConfig={localCatalog?.config.bind(localCatalog)}
          editing={draft.lines.find((row) => row.key === editingKey)}
          context={draft}
          currency={currency}
          lang={lang}
          onClose={close}
          onAdd={add}
        />
      )}
      {dialog === "returnPayment" && returnQuote && (
        <OrderModal title={t("Return without invoice","إرجاع بدون فاتورة")} busy={busy} onClose={close}>
          <div class="refund-review">
            <div class="refund-amount"><Icon name="return" size={26}/><div>
              <small>{t("Refund total","إجمالي المبلغ المسترد")}</small>
              <strong dir="ltr">{returnQuote.amount.toLocaleString(lang, {minimumFractionDigits:2, maximumFractionDigits:2})} <small>{returnQuote.currency}</small></strong>
            </div></div>
            <div class="refund-customer"><div><small>{t("Customer","العميل")}</small><b>{draft.customer}</b></div>
              <button disabled={busy} onClick={()=>show("customer")}>{t("Change customer","تغيير العميل")}</button></div>
            <fieldset disabled={busy}><legend>{t("Refund method","وسيلة رد المبلغ")}</legend>
              <div class="refund-methods">{returnQuote.methods.map(method=><label key={method}>
                <input type="radio" name="refund-method" checked={method===refundMethod} onChange={()=>setRefundMethod(method)}/>{method}
              </label>)}</div>
            </fieldset>
            {!returnQuote.methods.length && <p>{t("No refund method is enabled on this till.", "لم يتم تفعيل وسيلة رد في نقطة البيع.")}</p>}
            {error && <p role="alert">{error}</p>}
            <button class="refund-confirm" disabled={busy || !refundMethod} onClick={()=>void run(async()=>{await submitRefund();})}>{t("Confirm refund","تأكيد رد المبلغ")}</button>
          </div>
        </OrderModal>
      )}
      {dialog === "invoiceReturn" && draft.returnAgainst && (
        <Suspense fallback={null}>
          <ReturnDialog
            store={store}
            invoice={draft.returnAgainst}
            initial={Object.fromEntries(draft.lines.map(line => [line.key, line.qty]))}
            t={t}
            close={close}
            completed={name => {
              reset();
              navigate("pos");
              inform(t("Return approved", "تم اعتماد المرتجع") + " · " + name);
              refresh(n => n + 1);
              refreshAfterSale();
            }}
          />
        </Suspense>
      )}
      {dialog === "retailApproval" && approvalStep && <RetailApproval t={t} step={approvalStep}
        close={() => {setApprovalStep(undefined); show(null);}}/>}
      {dialog === "editPrice" && inspected && <PriceEditor cart={draft} line={inspected} lang={lang} close={close} done={name=>{
        setDraft({...draft,grand_total:undefined,lines:draft.lines.map(line=>line.key===inspected.key ? {...line,invoice_title:name} : line)});
        close();refresh(n=>n+1);
      }}/>}
      {dialog === "pay" && (
        <div hidden={!!reviewInvoice}><OrderModal title={t("Complete the sale","إتمام البيع")} busy={busy} onClose={close} className="checkout-modal split-checkout">
          <div class="checkout-columns">
          <aside class="checkout-order" aria-label={t("Order summary", "ملخص الطلب")}>
            <ul>{draft.lines.map(row => <li key={row.key}>
              <span dir="ltr">{row.qty}×</span><span dir="auto">{row.invoice_title || row.title}</span>
              <b dir="ltr">{(row.qty * (quotedLines.get(row.key)?.rate ?? row.price)).toLocaleString("en-EG", {minimumFractionDigits: 2, maximumFractionDigits: 2})}</b>
            </li>)}</ul>
            <dl>{([[t("Subtotal", "المجموع"), subtotal], [t("Discount", "الخصم"), -(prices?.discount ?? draft.discount_amount ?? 0)],
              [t("Tax", "الضريبة"), prices?.tax ?? draft.tax_total ?? 0], [t("Rounding", "التقريب"), Number((payable - total).toFixed(2))]] as const)
              .filter(([, value], index) => !index || value).map(([label, value]) => <div key={label}><dt>{label}</dt>
                <dd dir="ltr">{value.toLocaleString("en-EG", {minimumFractionDigits: 2, maximumFractionDigits: 2})}</dd></div>)}</dl>
          </aside>
          <div class="checkout-pay">
          <LoyaltyCheckout offer={prices?.loyalty} due={roundPayable(draft.grand_total || 0,rounding)} customer={draft.customer}
            subtitle={prices && saleCurrency!==prices.base_currency ? `${(payable*prices.conversion_rate).toFixed(2)} ${prices.base_currency} · 1 ${saleCurrency} = ${prices.conversion_rate} ${prices.base_currency}` : t("Retail sale","بيع تجزئة")} currency={saleCurrency} methods={ws.profile?.payments || []}
            t={t} disabled={false} busy={busy} error={error}
            allowCredit={prices?.currency===prices?.base_currency && !!ws.profile?.allow_partial_payment && !!draft.customer && draft.customer !== ws.profile.customer}
            onPay={(payments,on_account,redemption)=>void run(async()=>{
              const cart = { ...draft, ...redemption };
              const due = roundPayable(draft.grand_total || 0, rounding);
              if (localUSB && ws.profile?.auto_receipt) void window.rmsLocalPrint?.warm();
              let result: CheckoutResult;
              if (ws.profile?.auto_receipt && !localUSB) {
                const prepared = await rpc<PreparedReceipt>(invoiceApi + "prepare_checkout_receipt", {
                  cart, payments, on_account, automatic: true, expected_total: due, expected_quote: prices?.quote_hash,
                  parallel: true,
                });
                result = "checkout" in prepared
                  ? await waitForInvoice(prepared.checkout, true)
                  : await submitCheckout(cart, prepared.quote, prepared.due, payments, on_account, false);
                inform(checkoutNotice(result));
              } else {
                result = await submitCheckout(cart, prices, due, payments, on_account, ws.profile?.auto_receipt ? undefined : false);
                if (result.print_job) inform(checkoutNotice(result));
              }
              setReceipt({invoice:result.pos_invoice, order:result.pos_invoice, slip:result.local_receipt});
              reset();show("receipt");refreshAfterSale();
              await Promise.all([
                result.local_receipt && ws.profile?.auto_receipt ? printSavedReceipt(result) : undefined,
                held(),
              ]);
            })}>
            {registerError instanceof SavedInvoiceConflict &&
              <button type="button" class="button secondary" onClick={() => setReviewInvoice({invoice: registerError.invoice, message: error})}>{t("View saved invoice", "عرض الفاتورة المحفوظة")}</button>}
            {ws.profile?.allow_partial_payment && draft.customer===ws.profile.customer && <button type="button" class="rx-link" onClick={()=>show("customer")}>{t("Choose customer for partial payment","اختيار عميل للدفع الجزئي")}</button>}
          </LoyaltyCheckout>
          </div></div>
        </OrderModal></div>
      )}
      {reviewInvoice && <ReceiptDialog invoice={reviewInvoice.invoice} order={reviewInvoice.invoice} conflict={reviewInvoice.message}
        printable={false} onClose={() => setReviewInvoice(undefined)} t={t}/>}
      {dialog === "receipt" && receipt && <ReceiptDialog invoice={receipt.invoice} order={receipt.order} initialSlip={receipt.slip}
        success printable={!!permitted.can_reprint_receipts} onClose={() => {
          close();
          requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".register-search input")?.focus());
        }} t={t}/>}
      {dialog === "customer" && (
        <CustomerDialog
          store={store}
          lang={lang}
          onClose={close}
          defaultCustomer={ws.profile?.customer}
          currentCustomer={draft.customer}
          priceList={ws.profile?.selling_price_list}
          canViewHistory={!!permitted.can_view_sales_history}
          currency={currency}
          compareTotal={async (customer) => {
            if (!draft.lines.length) return;
            const currentTotal = prices?.total ?? (draft.pendingDiscount ? undefined : draft.grand_total);
            const [before, after] = await Promise.all([
              currentTotal ?? quoteOrder(draft).then((q) => q.total),
              quoteOrder(draft, customer).then((q) => q.total),
            ]);
            if (before !== after) return { before, after };
          }}
          onPick={(c) => {
            setDraft({ ...draft, customer: c.name, grand_total: undefined, tax_total: undefined });
            close();
          }}
        />
      )}
      {dialog === "session" && (
        <SessionDialog
          key={store}
          lang={lang}
          ws={ws}
          dirty={!!draft.lines.length}
          onClose={close}
          locked={mustOpenShift}
          onSwitchCashier={() => void run(switchCashier)}
          onChanged={async (msg) => {
            await start(store, false);
            show(null);
            inform(msg);
          }}
          onStore={async (name) => {
            await run(async () => {
              await start(name);
              show("session");
            });
          }}
        />
      )}
      {dialog === "metadata" && (
        <MetadataDialog
          order={draft}
          requireTable={!!kind?.require_table}
          requireReference={!!kind?.require_external_reference}
          lang={lang}
          onClose={close}
          onSave={(updated) => {
            setDraft(updated);
            show(null);
            if (next) void run(() => perform(next, updated));
            nextAction(undefined);
          }}
        />
      )}
      {dialog === "discount" && (
        <DiscountDialog
          busy={busy}
          order={draft}
          lang={lang}
          onSave={d => {
            if (!d.lines.length) {
              setDraft({...d, discountApproval: undefined}); show(null);
              inform(t("Discount will be verified at payment", "سيتم التحقق من الخصم عند الدفع"));
              return;
            }
            void run(() => reviewDiscount(d, async approved => {
              setDraft(approved); show(null);
              inform(t("Discount applied", "تم تطبيق الخصم"));
            }));
          }}
          onClose={close}
        />
      )}
      {dialog === "context" &&
        custom(
          t("Price list and order details", "قائمة الأسعار وبيانات الطلب"),
          <>
            <label>
              {t("Selling price list", "قائمة أسعار البيع")}
              <select class="input" value={draft.price_list || ""}
                disabled={!open || !permitted.can_checkout || busy || !sellingLists}
                onChange={e => {
                  const value = e.currentTarget.value;
                  const updated = {...draft, price_list:value || undefined, subtotal:undefined, tax_total:undefined, grand_total:undefined};
                  void run(async () => {
                    setListError("");
                    try {
                      if (updated.lines.length) {
                        const amounts = await quoteOrder(updated);
                        setQuote({...amounts, draft:updated});
                      }
                      setDraft(updated);
                    } catch (error) {
                      setListError(errorMessage(error));
                    }
                  });
                }}>
                <option value="">{t("Automatic · customer or POS default", "تلقائي · قائمة العميل أو نقطة البيع")}</option>
                {draft.price_list && !sellingLists?.some(list => list.name === draft.price_list) &&
                  <option value={draft.price_list}>{draft.price_list}</option>}
                {sellingLists?.map(list => <option key={list.name} value={list.name}>{list.name} · {list.currency}</option>)}
              </select>
            </label>
            {listError && <div role="alert">{listError} {!sellingLists && <button class="button secondary" onClick={() => retryLists(n => n + 1)}>{t("Retry", "إعادة المحاولة")}</button>}</div>}
            <label>
              {t("Brand", "البراند")}
              <select
                class="input"
                value={draft.brand}
                disabled={!!draft.lines.length || !!draft.name}
                onChange={(e) => setDraft({ ...draft, brand: e.currentTarget.value })}
              >
                {ws.boot.brands?.map((b) => (
                  <option value={b.name}>{b.title}</option>
                ))}
              </select>
            </label>
            <label>
              {t("Order type", "نوع الطلب")}
              <select
                class="input"
                value={draft.order_type}
                disabled={!!draft.lines.length || !!draft.name}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    order_type: e.currentTarget.value,
                    dining_table: "",
                    dining_area: "",
                    external_reference: "",
                  })
                }
              >
                {ws.boot.order_types?.map((b) => (
                  <option value={b.name}>{b.title}</option>
                ))}
              </select>
            </label>
            <p>
              {[
                kind?.tax_template,
                draft.dining_table,
                draft.external_reference,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <button
              class="button primary"
              disabled={busy}
              onClick={() => {
                if ((kind?.require_table || kind?.require_external_reference)) {
                  nextAction(undefined);
                  show("metadata");
                } else close();
              }}
            >
              {t("Continue", "متابعة")}
            </button>
          </>
        )}
      {dialog === "note" && (
        <Suspense fallback={null}><InvoiceDetails draft={draft} t={t} close={close}
          save={(order_notes, invoice_details) => {setDraft({...draft, order_notes, invoice_details});close();}}/></Suspense>
      )}
      {(dialog === "clear" || dialog === "reload") &&
        custom(
          dialog === "reload"
            ? t("Reload saved order?", "إعادة تحميل الطلب المحفوظ؟")
            : t("Clear this cart?", "إفراغ السلة؟"),
          <>
            <p>
              {dialog === "reload"
                ? t(
                    "Replace local edits with the current RMS order.",
                    "استبدل التعديلات المحلية بالطلب المحفوظ في RMS."
                  )
                : draft.name
                ? t("This cancels the saved order in RMS.", "سيتم إلغاء الطلب المحفوظ في RMS.")
                : t("Remove all items from this order?", "هل تريد حذف كل أصناف هذا الطلب؟")}
            </p>
            <div class="modal-actions">
              <button class="button secondary" onClick={close}>
                {t("Keep order", "الاحتفاظ بالطلب")}
              </button>
              <button
                class="button danger"
                onClick={() =>
                  void run(async () => {
                    if (dialog === "reload") {
                      const current = await loadInvoice(code);
                      if (["Paid", "Cancelled"].includes(current.status || "")) reset();
                      else {
                        setDraft(current);
                        show(null);
                      }
                      return;
                    }
                    if (!code) {
                      removeRowsAfterClear();
                      return;
                    }
                    if (!permitted.can_cancel_orders) return;
                    await rpc(invoiceApi+"discard", { name: code, modified:draft.modified });
                    reset();
                    await held();
                  })
                }
              >
                {dialog === "reload" ? t("Reload", "إعادة تحميل") : t("Clear cart", "إفراغ السلة")}
              </button>
            </div>
          </>
        )}
      {dialog === "help" && (
        <OrderModal title={t("Keyboard shortcuts", "اختصارات لوحة المفاتيح")} className="shortcut-modal" onClose={close}>
          <Shortcuts lang={lang} shortcuts={shortcuts} setShortcuts={changeShortcuts}
            saved={shortcutsSaved} tender={fastTender} />
        </OrderModal>
      )}
      {browserReceipt && (
        <iframe class="retail-print-frame" key={browserReceipt.token} title={t("Print receipt", "طباعة الإيصال")} aria-hidden="true"
          tabIndex={-1} sandbox="allow-same-origin allow-modals" srcDoc={browserReceipt.html}
          onLoad={event => {
            try {
              const frame = event.currentTarget.contentWindow;
              if (!frame) throw new Error(t("The print preview could not open.", "تعذّر فتح معاينة الطباعة."));
              frame.addEventListener("afterprint", () => {
                setBrowserReceipt(current => current === browserReceipt ? undefined : current);
                browserReceipt.done();
              }, { once: true });
              frame.print();
              setBrowserPrintOpened(true);
            } catch (error) {
              setBrowserReceipt(undefined);
              browserReceipt.fail(new Error(errorMessage(error)));
            }
          }} />
      )}
      {browserReceipt && browserPrintOpened && (
        <OrderModal title={t("Browser printing", "طباعة المتصفح")} onClose={() => {
          setBrowserReceipt(undefined);
          browserReceipt.fail(new Error(t("Browser printing was cancelled.", "أُلغيت الطباعة من المتصفح.")));
        }}>
          <div class="modal-body order-fields">
            <p>{t("If the print dialog has closed and the receipt printed, continue to save the invoice.",
              "إذا أُغلقت نافذة الطباعة وطُبع الإيصال، تابع لحفظ الفاتورة.")}</p>
            <button class="button primary" onClick={() => {
              setBrowserReceipt(undefined);
              browserReceipt.done();
            }}>{t("Receipt printed · Save invoice", "تمت الطباعة · حفظ الفاتورة")}</button>
          </div>
        </OrderModal>
      )}
      <Suspense fallback={null}>
        {dialog === "barcode" && <CameraScan lang={lang} close={()=>{close();requestAnimationFrame(()=>document.querySelector<HTMLInputElement>(".register-search input")?.focus());}}
          scan={code=>{ close(); void scanCode(code); }}/>}
      </Suspense>
      {dialog === "profile" &&
        custom(
          t("Cashier profile", "ملف الكاشير"),
          <>
            <h3>{session?.user_full_name || root.dataset.name}</h3>
            <p>
              {ws.boot.store?.title} · {ws.profile?.pos_profile}
            </p>
            {permitted.is_authorizer && <form class="order-fields" onSubmit={e => {
              e.preventDefault();
              void run(async () => {
                await rpc("rms.retail_approval.set_my_password", {pwd: myPassword});
                setMyPassword(""); inform(t("Approval password updated", "تم تغيير باسورد الاعتماد")); show(null);
              });
            }}>
              <label>{t("New approval password", "باسورد اعتماد جديد")}
                <input class="input" type="password" autoComplete="new-password" required maxLength={256} value={myPassword}
                  onInput={e => setMyPassword(e.currentTarget.value)}/></label>
              <button class="button secondary" disabled={busy || !myPassword}>{t("Set approval password", "تعيين باسورد الاعتماد")}</button>
            </form>}
            <button class="button primary" onClick={() => action("session")}>
              {t("Cashier session", "وردية الكاشير")}
            </button>
            <button class="button secondary" disabled={busy} onClick={()=>void run(async()=>{
              await rpc("rms.cashier_access.lock");
              localStorage.setItem("rms:terminal-change",String(Date.now()));
              location.reload();
            })}>{t("Lock register","قفل نقطة البيع")}</button>
            <button class="button secondary" disabled={busy || pendingSales.some(sale => !sale.existingInvoice)} onClick={()=>void run(switchCashier)}>
              {t("Switch cashier","تبديل الكاشير")}
            </button>
            <a href="/app" class="button secondary">
              {t("Open Desk", "فتح المكتب")}
            </a>
          </>
        )}
      </div>
    </ShortcutContext.Provider>
  );
}

async function switchCashier() {
  await rpc("frappe.handler.logout");
  localStorage.setItem("rms:terminal-change",String(Date.now()));
  location.replace("/login?redirect-to=" + encodeURIComponent(registerPath("pos")));
}

function LockedRegister() {
  const t = translate(document.documentElement.lang === "ar" ? "ar" : "en");
  const [pin,setPin] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  async function act(switchUser:boolean) {
    if (busy) return;
    setBusy(true);setError("");
    try {
      if (switchUser) await switchCashier();
      else {
        await rpc("rms.cashier_access.unlock",{pwd:pin});
        location.reload();
      }
    } catch (e) {setError(errorMessage(e));setPin("");setBusy(false);}
  }
  return <main class="app-shell future-register"><OrderModal title={t("Register locked","نقطة البيع مقفلة")} onClose={()=>{}} busy>
    <form class="refund-review" onSubmit={e=>{e.preventDefault();void act(false);}}>
      <strong>{root.dataset.name}</strong>
      <label>{t("Cashier PIN","الرقم السري للكاشير")} <input type="password" inputMode="numeric" autoComplete="off" autoFocus required maxLength={12} value={pin} onInput={e=>setPin(e.currentTarget.value)}/></label>
      {error && <p role="alert">{error}</p>}
      <button class="button primary" disabled={busy || !pin}>{t("Unlock","فتح القفل")}</button>
      <button type="button" class="button secondary" disabled={busy} onClick={()=>void act(true)}>{t("Switch cashier","تبديل الكاشير")}</button>
    </form>
  </OrderModal></main>;
}

window.addEventListener("storage",e=>{if(e.key==="rms:terminal-change")location.reload();});
window.addEventListener("pageshow",e=>{if(e.persisted)location.reload();});
render(root.dataset.locked==="1" ? <LockedRegister/> : <App />, root);
