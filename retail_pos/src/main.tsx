import { render, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import Shell, { type Page, type ShellAction, type ShellProduct } from "./Shell";
import { rpc } from "./api";
import { restoreLayoutPreferences } from "./cartLayout";
import {
  OrderConflict,
  addLine,
  confirmOrder,
  roundPayable,
  getConfig,
  loadOrder,
  makeLine,
  saveOrder,
  saveAnnotations,
  type CartLine,
  type OrderDraft,
  type ProductConfig,
} from "./orders";
import {
  DiscountDialog,
  MetadataDialog,
  OrderModal,
  PaymentDialog,
  ProductDialog,
} from "./OrderDialogs";
import { lazy, Suspense } from "preact/compat";
import { CustomerDialog, SessionDialog, Settings, Shortcuts } from "./RegisterTools";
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
import { BatchActions, ItemInspector, RemovalToast, restoreLines, type RemovedLines } from "./CartInspector";
import "./register.css";

const Secondary = lazy(() => import("./Secondary"));

const root = document.getElementById("app")!;
const userKey = "rms-retail:" + root.dataset.user;
const cacheKey = (ws: Workstation) => userKey + ":draft:" + ws.boot.session?.name;
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Stage = "pay" | "hold" | "confirm" | "switch";
type Dialog = ShellAction | "metadata" | "product" | "receipt" | "reload" | null;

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
      ...saved,
      columns: { ...defaults.columns, ...saved?.columns },
    });
  });
  const [layoutSaved, markLayoutSaved] = useState(true);
  const [draftSaved, markDraftSaved] = useState(true);
  const [ws, station] = useState<Workstation>();
  const [draft, setDraft] = useState<OrderDraft>();
  const [page, navigate] = useState<Page>("pos");
  const [dialog, show] = useState<Dialog>(null);
  const [busy, working] = useState(false);
  const guard = useRef(false);
  const [conflictName, conflict] = useState("");
  const [fatal, fail] = useState("");
  const [notice, inform] = useState("");
  const [error, showError] = useState("");
  const [products, setProducts] = useState<Product[]>([]);
  const [catalogError, catalogFail] = useState("");
  const [revision, refresh] = useState(0);
  const [catalogReady, catalogLoaded] = useState("");
  const [config, configure] = useState<ProductConfig>();
  const [inspectedId, inspect] = useState("");
  const [selected, select] = useState<string[]>([]);
  const [removed, setRemoved] = useState<RemovedLines>();
  const [editingKey, setEditingKey] = useState("");
  const [next, nextAction] = useState<Stage>();
  const target = useRef("");
  const [note, setNote] = useState("");
  const [receipt, setReceipt] = useState<{ invoice: string; order: string }>();
  const [quote, setQuote] = useState<{
    draft: OrderDraft;
    discount: number;
    subtotal: number;
    tax: number;
    total: number;
  }>();
  const [quoteError, pricingError] = useState("");
  const session = ws?.boot.session,
    open = session?.status === "Open";
  const kind = ws?.boot.order_types?.find((k) => k.name === draft?.order_type);
  const isSent = !!draft?.status && ["Confirmed", "In Preparation", "Ready"].includes(draft.status);

  const permitted = ws?.boot.permissions || {};
  const catalogKey = JSON.stringify([draft?.store, draft?.brand, draft?.order_type, revision]);
  const store = ws?.boot.store?.name || "";
  const currency = ws?.profile?.currency || ws?.boot.currency || "";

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
    markDraftSaved(!ws?.boot.session || !draft || writeJSON("sessionStorage", cacheKey(ws), draft));
  }, [ws?.boot.session?.name, draft]);
  const start = async (selectedStore?: string, restore = true) => {
    const data = await bootstrap(selectedStore);
    let cart = newDraft(data);
    if (restore && data.boot.session) {
      const cached = readJSON<OrderDraft>("sessionStorage", cacheKey(data));
      if (
        cached?.store === cart.store &&
        Array.isArray(cached.lines) &&
        data.boot.brands?.some((b) => b.name === cached.brand) &&
        data.boot.order_types?.some((k) => k.name === cached.order_type)
      ) {
        if (!cached.name && cached.client_id) cart = cached;
        else if (cached.name) {
          const state = await rpc<{ is_closed: boolean }>("get_order_state", {
            order_name: cached.name,
          });
          if (!state.is_closed) cart = cached;
        }
      }
    }
    station(data);
    setDraft(cart);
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
    catalogFail("");
    setProducts([]);
    catalogLoaded("");
    if (draft?.store && draft.brand && draft.order_type) {
      rpc<Product[]>("rms.api.retail_register.catalog", {
        store: draft.store,
        brand: draft.brand,
        order_type: draft.order_type,
      })
        .then((rows) => {
          if (active) {
            setProducts(rows);
            catalogLoaded(catalogKey);
          }
        })
        .catch((e) => {
          if (active) catalogFail(errorMessage(e));
        });
    }
    return () => {
      active = false;
    };
  }, [catalogKey]);

  useEffect(() => {
    let active = true;
    pricingError("");
    if (
      !draft?.lines.length ||
      (draft.grand_total != null && !draft.pendingDiscount) ||
      !open ||
      dialog === "pay"
    )
      return;
    const timer = setTimeout(() => {
      const items = draft.lines.map((row) => ({
        selling_product: row.product,
        qty: row.qty,
        option_parent: row.option_parent,
        modifiers: row.modifiers,
      }));
      rpc<{ subtotal: number; discount: number; tax: number; total: number }>(
        "rms.api.retail_register.quote",
        {
          store: draft.store,
          brand: draft.brand,
          order_type: draft.order_type,
          customer: draft.customer,
          items,
          discount:
            draft.pendingDiscount ||
            (draft.discount_value
              ? { type: draft.discount_type, value: draft.discount_value, reason: draft.discount_reason }
              : undefined),
        }
      )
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
  }, [draft, open, dialog === "pay"]);

  async function run(fn: () => Promise<void>) {
    if (guard.current) return;
    guard.current = true;
    working(true);
    showError("");
    conflict("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof OrderConflict) conflict(e.orderName);
      showError(errorMessage(e));
    } finally {
      guard.current = false;
      working(false);
    }
  }
  const held = async () => {
    if (!session || !permitted.can_view_open_orders) return;
    const list = await rpc<Held[]>("get_open_orders", { session_name: session.name });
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
    return !!draft && !!open && !!permitted.can_checkout && !guard.current && !row.locked && !draft.guest_checks?.length;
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
      if (!isSent && permitted.can_cancel_orders) show("clear");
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
      configure(await getConfig((variant && row.option_parent) || row.product, draft));
      setEditingKey(row.key);
      show("product");
    });
  }
  function useProduct(product: ShellProduct) {
    if (!draft || !open || !ws?.profile) {
      show("session");
      return;
    }
    if (guard.current || catalogReady !== catalogKey || !permitted.can_checkout) return;
    setEditingKey("");
    const row = product as Product;
    if (row.price == null && !row.has_options) {
      showError(t("This item has no selling price.", "لم يُحدد سعر بيع لهذا الصنف."));
      return;
    }
    if (row.has_options || row.has_modifiers) {
      void run(async () => {
        configure(await getConfig(row.name, draft));
        show("product");
      });
    } else {
      const line = makeLine({ ...row, uom: row.uom || "", has_options: false, options: [], modifier_groups: [] });
      setLines((lines) => addLine(lines, line));
    }
  }
  function quantity(id: string, qty: number) {
    if (guard.current || !open || !permitted.can_checkout || !Number.isFinite(qty) || qty < 0) return;
    const row = draft?.lines.find((r) => r.key === id);
    if (!row || !editable(row) || (row.whole && !Number.isInteger(qty))) return;
    if (qty === 0) removeRows([row]);
    else setLines((lines) => lines.map((line) => line.key === id ? { ...line, qty } : line));
  }
  async function resume(name: string) {
    const current = await loadOrder(name);
    if (["Paid", "Cancelled"].includes(current.status || ""))
      throw new Error(t("This order has already closed.", "تم إقفال هذا الطلب."));
    setDraft(current);
    show(null);
  }
  async function perform(action: Stage, order: OrderDraft) {
    if (!ws?.profile || !open) {
      show("session");
      return;
    }
    const type = ws.boot.order_types?.find((o) => o.name === order.order_type);
    if (
      (type?.require_table && !order.dining_table) ||
      (type?.require_external_reference && !order.external_reference)
    ) {
      nextAction(action);
      show("metadata");
      return;
    }
    if (action === "pay" || action === "confirm") {
      const saved = await confirmOrder(order, setDraft);
      if (action === "pay") show("pay");
      else {
        show(null);
        inform(t("Sent to preparation", "تم إرسال الطلب للتجهيز") + " · " + saved.name);
      }
      await held();
      return;
    }
    let toHold = order;
    const discount = order.pendingDiscount;
    if (discount) {
      const prepared = ["Confirmed", "In Preparation", "Ready"].includes(order.status || "");
      if (
        prepared &&
        (discount.value !== Number(order.discount_value || 0) ||
          (discount.value && discount.type !== order.discount_type))
      ) {
        throw new Error(
          t(
            "Complete payment to apply this discount to the confirmed order, or restore its original discount before holding.",
            "أكمل التحصيل لتطبيق الخصم على الطلب المؤكد، أو أعد الخصم الأصلي قبل تعليق الطلب."
          )
        );
      }
      toHold = prepared
        ? { ...order, pendingDiscount: undefined }
        : {
            ...order,
            pendingDiscount: undefined,
            discount_type: discount.type,
            discount_value: discount.value,
            discount_reason: discount.reason,
            discount_scope: ws.profile.manual_discount_scope || "Net Total",
          };
    }
    const saved = await saveOrder(toHold);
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
    if (
      ["hold", "new", "confirm", "pay", "clear", "customer", "discount", "note"].includes(id) &&
      !open
    ) {
      show("session");
      return;
    }
    if (id === "new" || id === "pay" || id === "hold" || id === "confirm") {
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
    if (id === "note") setNote(draft.order_notes || "");
    show(id);
  }
  const prices = quote?.draft === draft ? quote : undefined;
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
  const lockedMeta = isSent || !!draft.guest_checks?.length;
  const storeProblem = !ws.boot.store
    ? t(
        "No store is available to this cashier. Assign a local store in RMS to start selling.",
        "لا يوجد فرع متاح لهذا الكاشير. اربط المستخدم بفرع محلي في RMS لبدء البيع."
      )
    : !draft.brand || !draft.order_type
    ? t("Configure a brand and order type for this store.", "اضبط البراند ونوع الطلب لهذا الفرع.")
    : "";
  const total = prices?.total ?? draft.grand_total ?? subtotal;
  const rounding = ws.boot.brands?.find((b) => b.name === draft.brand)?.pos_rounding_method;
  const firstGuest = draft.guest_checks?.find((check) => check.status === "Open");
  const payable = Math.max(
    0,
    roundPayable(firstGuest?.grand_total ?? total, rounding) -
      Number(draft.reservation_deposit_balance || 0)
  );
  const missing = storeProblem || ws.profileError || ws.ordersError || catalogError || quoteError;
  return (
    <>
      <Shell
        lang={lang}
        onLanguage={() => language(lang === "en" ? "ar" : "en")}
        page={page}
        onPage={(p) => {
          if (!busy) {
            navigate(p);
            showError("");
          }
        }}
        canViewInvoices={!!permitted.can_view_sales_history}
        cashier={session?.user_full_name || root.dataset.name || root.dataset.user || ""}
        store={ws.boot.store?.title || ""}
        currency={currency}
        orders={ws.held.map((r) => ({ name: r.name, title: r.name + " · " + r.status }))}
        order={code}
        onOrder={(name) => {
          if (name === code || !name) return;
          target.current = name;
          void run(() => (draft.lines.length ? perform("switch", draft) : resume(name)));
        }}
        customer={draft.customer || t("Choose customer", "اختر العميل")}
        priceList={ws.profile?.selling_price_list || "—"}
        products={catalogReady === catalogKey ? products : []}
        categories={categories}
        lines={draft.lines.map((row) => ({
          id: row.key,
          product: row.product,
          title: row.title,
          qty: row.qty,
          rate: row.price,
          amount: row.qty * row.price,
          uom: row.uom,
          barcode: catalogIndex.get(row.product)?.barcodes?.[0],
          customFields: row.customFields,
          warehouse: row.warehouse || catalogIndex.get(row.product)?.warehouse,
          itemCode: row.itemCode || catalogIndex.get(row.product)?.item_code,
          notes: row.notes,
          whole: row.whole,
          locked: row.locked || !!draft.guest_checks?.length || !open || !permitted.can_checkout,
          details: [...row.modifiers.map((m) => m.title), row.notes].filter(Boolean).join(" · "),
        }))}
        totals={{
          subtotal,
          discount: prices?.discount ?? draft.discount_amount ?? 0,
          tax: prices?.tax ?? draft.tax_total ?? (draft.lines.length ? null : 0),
          total,
          payable,
        }}
        note={draft.order_notes}
        workspaceSaved={layoutSaved && draftSaved}
        sessionLabel={
          session?.status === "Closing"
            ? t("Closing", "جارٍ الإقفال")
            : open
            ? t("Shift open", "وردية مفتوحة")
            : t("Shift closed", "وردية مغلقة")
        }
        busy={busy}
        preferences={prefs}
        onPreferences={preferences}
        dialogOpen={!!dialog}
        onAction={action}
        onAdd={useProduct}
        onQuantity={quantity}
        selectedIds={selectedRows.map((row) => row.key)}
        onSelection={select}
        inspectedId={inspected?.key}
        onInspect={(id) => inspect(id)}
        onCustomField={open && permitted.can_checkout ? (id, field, value) => {
          if (guard.current || !open || !permitted.can_checkout) return;
          const lines = draft.lines.map((row) => row.key === id ? { ...row, customFields: { ...row.customFields, [field]: value } } : row);
          if (draft.name) saveAnnotations(draft.name, lines);
          setDraft({ ...draft, lines });
        } : undefined}
        rowInspector={inspected && <ItemInspector key={inspected.key} line={inspected}
          product={catalogIndex.get(inspected.product)} parent={catalogIndex.get(inspected.option_parent || "")}
          lang={lang} currency={currency} editable={editable(inspected)} index={inspectedIndex} count={draft.lines.length}
          stockUsed={draft.lines.filter((row) => row.product === inspected.product).reduce((sum, row) => sum + row.qty, 0)}
          close={() => inspect("")} move={(step) => inspect(draft.lines[inspectedIndex + step]?.key || "")}
          quantity={(qty) => quantity(inspected.key, qty)}
          note={(notes) => {
            if (editable(inspected)) setDraft({...draft, lines:draft.lines.map((row) => row.key === inspected.key ? {...row, notes} : row)});
          }}
          configure={(variant) => editOptions(inspected, variant)} remove={() => removeRows([inspected])}/>}
        batchActions={selectedRows.length > 0 && <BatchActions lang={lang} count={selectedRows.length}
          allowed={selectedRows.every(editable)} busy={busy} clear={() => select([])} remove={() => removeRows(selectedRows)}
          discount={open && permitted.can_apply_manual_discount && !draft.guest_checks?.length ? () => action("discount") : undefined}/>}
        allowed={{
          discount: permitted.can_apply_manual_discount,
          hold: permitted.can_checkout && permitted.can_view_open_orders,
          new: !draft.lines.length || permitted.can_view_open_orders,
          clear: !lockedMeta && (!draft.name || permitted.can_cancel_orders),
          pay: permitted.can_checkout,
          confirm: permitted.can_checkout,
          customer: !lockedMeta,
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
          />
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
              store={store}
              sessionName={session?.name}
              currency={currency}
              lang={lang}
              permissions={permitted}
            />
          </Suspense>
        ) : page === "invoices" || page === "payments" ? (
          <p class="secondary-view">{storeProblem}</p>
        ) : null}
      </Shell>
      <div class="app-shell dense-register future-register retail-overlays" data-theme={prefs.theme || "night"}>
      {(error || (missing && page === "pos")) && (
        <div class="retail-alert" role="alert">
          <span>{error || missing}</span>
          {error && (draft.name || conflictName) && (
            <button onClick={() => show("reload")}>{t("Reload order", "إعادة تحميل الطلب")}</button>
          )}
          {error ? (
            <button onClick={() => showError("")} aria-label={t("Dismiss", "إغلاق")}>
              ×
            </button>
          ) : (
            <button
              onClick={() => {
                if (storeProblem || ws.profileError || ws.ordersError) void run(() => start(store));
                else if (quoteError) setDraft({ ...draft });
                else refresh((x) => x + 1);
              }}
            >
              {t("Refresh", "تحديث")}
            </button>
          )}
        </div>
      )}
      {removed && removed.scope === scope && page === "pos" && !dialog && !busy && open &&
        <RemovalToast lang={lang} removed={removed} undo={undoRemoval} dismiss={() => setRemoved(undefined)}/>}
      {notice && (
        <div class="toast" role="status">
          <span>
            <Icon name="check" size={15} />
          </span>
          {notice}
        </div>
      )}
      {dialog === "product" && config && (
        <ProductDialog
          config={config}
          editing={draft.lines.find((row) => row.key === editingKey)}
          context={draft}
          currency={currency}
          lang={lang}
          onClose={close}
          onAdd={add}
        />
      )}
      {dialog === "pay" && (
        <PaymentDialog
          order={draft}
          methods={(session?.payments || ws.profile?.payments || []).map(
            (row) =>
              ws.profile?.payments.find((method) => method.mode_of_payment === row.mode_of_payment) ||
              row
          )}
          currency={currency}
          lang={lang}
          rounding={rounding}
          canDiscount={permitted.can_apply_manual_discount}
          onClose={close}
          onUpdated={setDraft}
          onPaid={(result) => {
            setReceipt({ invoice: result.pos_invoice, order: draft.name! });
            reset();
            show("receipt");
            refresh((n) => n + 1);
            void held().catch((e) => showError(errorMessage(e)));
          }}
        />
      )}
      {dialog === "receipt" && receipt && <ReceiptDialog invoice={receipt.invoice} order={receipt.order}
        success printable={!!permitted.can_reprint_receipts} onClose={close} t={t}/>}
      {dialog === "customer" && (
        <CustomerDialog
          store={store}
          lang={lang}
          onClose={close}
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
          order={draft}
          lang={lang}
          onSave={(d) => {
            setDraft(d);
            close();
            inform(t("Discount will be verified at payment", "سيتم التحقق من الخصم عند الدفع"));
          }}
          onClose={close}
        />
      )}
      {dialog === "context" &&
        custom(
          t("Order details", "بيانات الطلب"),
          <>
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
                ws.profile?.selling_price_list,
                kind?.tax_template,
                draft.dining_table,
                draft.external_reference,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <button
              class="button primary"
              onClick={() => {
                if (!lockedMeta && (kind?.require_table || kind?.require_external_reference)) {
                  nextAction(undefined);
                  show("metadata");
                } else close();
              }}
            >
              {t("Continue", "متابعة")}
            </button>
          </>
        )}
      {dialog === "note" &&
        custom(
          t("A note for this order", "ملاحظة لهذا الطلب"),
          <>
            <textarea
              class="input"
              data-autofocus
              maxLength={2000}
              value={note}
              onInput={(e) => setNote(e.currentTarget.value)}
            />
            <button
              class="button primary"
              onClick={() => {
                if (isSent && draft.name)
                  void run(async () => {
                    const r = await rpc<{ modified: string; conflict?: boolean }>("update_order_notes", {
                      order_name: draft.name,
                      notes: note,
                      expected_modified: draft.modified,
                    });
                    if (r.conflict)
                      throw new Error(
                        t("The order changed. Reload it first.", "تغير الطلب. أعد تحميله أولًا.")
                      );
                    setDraft({ ...draft, order_notes: note, modified: r.modified });
                    show(null);
                  });
                else {
                  setDraft({ ...draft, order_notes: note });
                  close();
                }
              }}
            >
              {t("Save note", "حفظ الملاحظة")}
            </button>
          </>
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
                      const current = await loadOrder(conflictName || code);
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
                    if (!permitted.can_cancel_orders || lockedMeta) return;
                    await rpc("cancel_order", { order_name: code });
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
      {dialog === "help" &&
        custom(t("Built for your keyboard", "اختصارات تسرّع شغلك"), <Shortcuts lang={lang} />)}
      {dialog === "barcode" &&
        custom(
          t("Ready to scan", "جاهز للمسح"),
          <>
            <div class="scanner-visual">
              <Icon name="barcode" size={84} />
            </div>
            <p>
              {t(
                "Focus search with F2, scan the item barcode and press Enter.",
                "اضغط F2 للبحث، ثم امسح باركود الصنف واضغط Enter."
              )}
            </p>
            <button
              class="button primary"
              onClick={() => {
                close();
                requestAnimationFrame(() =>
                  document.querySelector<HTMLInputElement>(".register-search input")?.focus()
                );
              }}
            >
              {t("Start scanning", "بدء المسح")}
            </button>
          </>
        )}
      {dialog === "profile" &&
        custom(
          t("Cashier profile", "ملف الكاشير"),
          <>
            <h3>{session?.user_full_name || root.dataset.name}</h3>
            <p>
              {ws.boot.store?.title} · {ws.profile?.pos_profile}
            </p>
            <button class="button primary" onClick={() => show("session")}>
              {t("Cashier session", "وردية الكاشير")}
            </button>
            <a href="/app" class="button secondary">
              {t("Open Desk", "فتح المكتب")}
            </a>
          </>
        )}
      </div>
    </>
  );
}

render(<App />, root);
