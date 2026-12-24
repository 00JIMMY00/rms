import { ShortcutContext, shortcutKey } from "./shortcuts";
import type { ComponentChildren } from "preact";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { rpc } from "./api";
import { Icon } from "./Icon";
import {
  getConfig,
  makeLine,
  type CartLine,
  type Discount,
  type Modifier,
  type OrderContext,
  type OrderDraft,
  type ProductConfig,
} from "./orders";

type DialogProps = { onClose: () => void; lang?: string };
const translator = (lang?: string) => (english: string, arabic: string) =>
  lang === "ar" ? arabic : english;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const number = (amount: number) => amount.toLocaleString("en", { maximumFractionDigits: 2 });

export function OrderModal(props: {
  title: string;
  subtitle?: string;
  className?: string;
  onClose: () => void;
  children: ComponentChildren;
  busy?: boolean;
  /** Stays up until its task is done: no close button, Escape or backdrop dismissal. */
  locked?: boolean;
}) {
  const shortcuts = useContext(ShortcutContext);
  const panel = useRef<HTMLElement>(null);
  const controls =
    'button:not(:disabled),input:not(:disabled):not([type="hidden"]),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]';
  useLayoutEffect(() => {
    const previous = document.activeElement;
    const target = panel.current?.querySelector<HTMLElement>("[data-autofocus]") || panel.current;
    target?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  useLayoutEffect(() => {
    // Fields disabled while saving cannot hold focus, so bring it back for typing, Escape and shortcuts.
    if (props.busy || !panel.current || panel.current.contains(document.activeElement)) return;
    const field = panel.current.querySelector<HTMLElement>("[data-autofocus]");
    field?.focus();
    if (!field || document.activeElement !== field) panel.current.focus();
  }, [props.busy]);
  return (
    <div
      class="modal-overlay"
      onClick={(e) => {
        if (!props.busy && !props.locked && e.target === e.currentTarget) props.onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        tabIndex={-1}
        ref={panel}
        class={`modal ${props.className || ""}`}
        onKeyDown={(event) => {
          if (shortcutKey(event) === shortcuts.close) {
            event.preventDefault();
            event.stopPropagation();
            if (!props.busy && !props.locked) props.onClose();
          }
          if (event.key !== "Tab") return;
          const items = Array.from(panel.current?.querySelectorAll<HTMLElement>(controls) || []).filter(
            (el) => el.offsetParent !== null
          );
          if (!items.length) {
            event.preventDefault();
            return;
          }
          const first = items[0],
            last = items[items.length - 1];
          if (
            event.shiftKey &&
            (document.activeElement === first || document.activeElement === panel.current)
          ) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <div class="modal-heading">
          <div>
            <h2>{props.title}</h2>
            {props.subtitle && <p>{props.subtitle}</p>}
          </div>
          {!props.locked && <button
            type="button"
            class="icon-button"
            disabled={props.busy}
            aria-label="Close / إغلاق"
            onClick={props.onClose}
          >
            <Icon name="x" />
          </button>}
        </div>
        {props.children}
      </section>
    </div>
  );
}

function ErrorText({ error }: { error: string }) {
  return error ? (
    <p role="alert" class="order-error">
      {error}
    </p>
  ) : null;
}

export function ProductDialog({
  config,
  context,
  currency,
  lang,
  onClose,
  onAdd,
  editing,
  localConfig,
}: DialogProps & {
  config: ProductConfig;
  context: OrderContext;
  currency: string;
  onAdd: (line: CartLine) => void;
  editing?: CartLine;
  localConfig?: (name: string, uom?: string, batch?: string) => ProductConfig;
}) {
  const t = translator(lang);
  const [path, setPath] = useState([config]);
  const [modifiers, setModifiers] = useState<Modifier[]>(
    config.name === editing?.product ? editing.modifiers : []
  );
  const [qty, setQty] = useState(String(editing?.qty || config.scanQty || 1));
  const [batch,setBatch] = useState(config.batch || editing?.batch || "");
  const [serial,setSerial] = useState(config.serial || editing?.serial || "");
  const [notes, setNotes] = useState(editing?.notes || "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const leaf = path[path.length - 1];
  const choose = async (depth: number, name: string) => {
    const branch = path.slice(0, depth + 1);
    setPath(branch);
    setModifiers([]); setBatch("");setSerial("");
    setError("");
    if (!name) return;
    setLoading(true);
    try {
      setPath([...branch, localConfig ? localConfig(name) : await getConfig(name, context)]);
    } catch (e) {
      setError(message(e));
    } finally {
      setLoading(false);
    }
  };
  const validGroups = leaf.modifier_groups.every((group) => {
    const count = modifiers.filter((row) => row.modifier_group === group.name).length;
    return count >= group.min_selections && (!group.max_selections || count <= group.max_selections);
  });
  const valid =
    !loading &&
    !leaf.has_options &&
    leaf.price != null &&
    validGroups && (!leaf.has_batch || !!batch) && (!leaf.has_serial || (!!serial.trim() && Number(qty)*(leaf.factor || 1)===1)) &&
    Number(qty) > 0 &&
    (!leaf.must_be_whole_number || Number.isInteger(Number(qty)));
  return (
    <OrderModal title={config.title} onClose={onClose}>
      <form
        class="modal-body order-fields"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid)
            onAdd(
              makeLine(
                {...leaf,batch,serial:serial.trim(),priceLabel:leaf.priceLabel || editing?.priceLabel,barcode:leaf.barcode || editing?.barcode},
                path.length > 1 ? config.name : editing?.option_parent,
                modifiers,
                Number(qty),
                notes.trim()
              )
            );
        }}
      >
        {path.map(
          (node, i) =>
            !!node.has_options && (
              <label key={node.name}>
                {node.option_attribute || node.title}
                <select
                  class="input"
                  value={path[i + 1]?.name || ""}
                  disabled={loading}
                  onChange={(e) => void choose(i, e.currentTarget.value)}
                >
                  <option value="">{t("Select an option", "اختر أحد الخيارات")}</option>
                  {node.options.map((opt) => (
                    <option
                      key={opt.name}
                      value={opt.name}
                      disabled={!opt.has_options && opt.price == null}
                    >
                      {opt.attribute_value || opt.title}
                      {opt.price != null ? ` · ${number(opt.price)} ${currency}` : ""}
                    </option>
                  ))}
                </select>
              </label>
            )
        )}
        {!leaf.has_options &&
          leaf.modifier_groups.map((group) => {
            const selected = modifiers.filter((row) => row.modifier_group === group.name);
            return (
              <fieldset key={group.name}>
                <legend>
                  {group.title}{" "}
                  {group.min_selections > 0 && `(${t("min.", "الأدنى")} ${group.min_selections})`}
                </legend>
                {group.options.map((option) => {
                  const checked = selected.some((row) => row.modifier_product === option.name);
                  return (
                    <label class="order-choice" key={option.name}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={
                          !checked &&
                          group.allow_multiple_selections &&
                          group.max_selections > 0 &&
                          selected.length >= group.max_selections
                        }
                        onChange={() =>
                          setModifiers((previous) => {
                            const others = previous.filter(
                              (row) =>
                                row.modifier_group !== group.name ||
                                (group.allow_multiple_selections && row.modifier_product !== option.name)
                            );
                            return checked
                              ? others
                              : [
                                  ...others,
                                  {
                                    modifier_group: group.name,
                                    modifier_product: option.name,
                                    qty: 1,
                                    title: option.title,
                                    selling_price: option.selling_price,
                                  },
                                ];
                          })
                        }
                      />
                      <span>{option.title}</span>
                      <small>
                        {option.selling_price ? `+ ${number(option.selling_price)} ${currency}` : ""}
                      </small>
                    </label>
                  );
                })}
              </fieldset>
            );
          })}
        {leaf.has_batch && <label>{t("Batch","التشغيلة")}
          <select class="input" required value={batch} disabled={loading} onChange={async e=>{
            const value=e.currentTarget.value;setBatch(value);setLoading(true);setError("");
            try {const updated=localConfig ? localConfig(leaf.name,leaf.uom,value) : await getConfig(leaf.name,context,leaf.uom,value);setPath([...path.slice(0,-1),updated]);}
            catch(e){setError(message(e));setBatch("");}finally{setLoading(false);}
          }}>
            <option value="">{t("Select batch","اختَر التشغيلة")}</option>
            {leaf.batches?.map(b=><option key={b.name} value={b.name}>{b.name} · {b.available} {t("in stock","في المخزون")} {b.expiry ? " · "+b.expiry : ""}</option>)}
          </select>
        </label>}
        {leaf.has_serial && <label>{t("Serial number","الرقم المسلسل")}<input class="input" required value={serial} onInput={e=>setSerial(e.currentTarget.value)}/></label>}
        <label>
          {t("Quantity", "الكمية")}
          <input
            class="input"
            type="number"
            min={leaf.must_be_whole_number ? 1 : 0.000001}
            step={leaf.must_be_whole_number ? 1 : "any"}
            required
            readOnly={!!(leaf.priceLabel || editing?.priceLabel)}
            value={qty}
            onInput={(e) => setQty(e.currentTarget.value)}
          />
        </label>
        <label>
          {t("Item note", "ملاحظة الصنف")}
          <input
            class="input"
            maxLength={1000}
            value={notes}
            onInput={(e) => setNotes(e.currentTarget.value)}
          />
        </label>
        <ErrorText error={error} />
        <button class="button primary" disabled={!valid}>
          {loading
            ? t("Loading…", "جارٍ التحميل…")
            : editing
            ? t("Update item", "تحديث الصنف")
            : t("Add to order", "أضف إلى الطلب")}
        </button>
      </form>
    </OrderModal>
  );
}

interface Table {
  name: string;
  title: string;
  dining_area: string;
  dining_area_title: string;
  occupied: boolean;
}
export function MetadataDialog({
  order,
  requireTable,
  requireReference,
  lang,
  onClose,
  onSave,
}: DialogProps & {
  order: OrderDraft;
  requireTable: boolean;
  requireReference: boolean;
  onSave: (draft: OrderDraft) => void;
}) {
  const t = translator(lang);
  const [tables, setTables] = useState<Table[]>([]);
  const [table, setTable] = useState(order.dining_table || "");
  const [ref, setRef] = useState(order.external_reference || "");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!requireTable) return;
    let alive = true;
    setError("");
    rpc<Table[]>("get_tables", { store: order.store })
      .then((rows) => {
        if (alive) setTables(rows);
      })
      .catch((e) => {
        if (alive) setError(message(e));
      });
    return () => {
      alive = false;
    };
  }, [requireTable, order.store, retry]);
  return (
    <OrderModal title={t("Order details", "بيانات الطلب")} onClose={onClose}>
      <form
        class="modal-body order-fields"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            ...order,
            external_reference: ref.trim(),
            dining_table: table,
            dining_area: tables.find((row) => row.name === table)?.dining_area || order.dining_area,
          });
        }}
      >
        {requireTable && (
          <label>
            {t("Dining table", "الطاولة")}
            <select
              class="input"
              required
              value={table}
              onChange={(e) => setTable(e.currentTarget.value)}
            >
              <option value="">{t("Choose a table", "اختر طاولة")}</option>
              {tables.map((row) => (
                <option value={row.name} key={row.name}>
                  {row.dining_area_title} · {row.title}
                  {row.occupied ? ` · ${t("Occupied", "مشغولة")}` : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {requireReference && (
          <label>
            {t("External reference", "المرجع الخارجي")}
            <input class="input" required value={ref} onInput={(e) => setRef(e.currentTarget.value)} />
          </label>
        )}
        <ErrorText error={error} />
        {error && (
          <button class="button secondary" type="button" onClick={() => setRetry(retry + 1)}>
            {t("Retry", "إعادة المحاولة")}
          </button>
        )}
        <button
          class="button primary"
          disabled={(requireTable && !table) || (requireReference && !ref.trim())}
        >
          {t("Continue", "متابعة")}
        </button>
      </form>
    </OrderModal>
  );
}

function DiscountFields({
  initial,
  lang,
  onApply,
}: {
  initial: Discount;
  lang?: string;
  onApply: (discount: Discount) => void;
}) {
  const t = translator(lang);
  const [discount, setDiscount] = useState(initial);
  return (
    <form
      class="order-fields"
      onSubmit={(e) => {
        e.preventDefault();
        onApply({ ...discount, reason: discount.reason.trim() });
      }}
    >
      <div class="rx-segments" role="group" aria-label={t("Discount type", "نوع الخصم")}>
        {([["Percentage", t("Percentage", "نسبة مئوية")], ["Amount", t("Amount", "مبلغ")]] as const).map(([type, label]) => (
          <button key={type} type="button" aria-pressed={discount.type === type}
            onClick={() => setDiscount({ ...discount, type })}>{label}</button>
        ))}
      </div>
      {discount.type === "Percentage" && (
        <div class="discount-options">
          {[0, 5, 10, 15, 20].map((n) => (
            <button
              type="button"
              key={n}
              class={discount.value === n ? "selected" : ""}
              onClick={() => setDiscount({ ...discount, value: n })}
            >
              {n}%
            </button>
          ))}
        </div>
      )}
      <label>
        {t("Discount value", "قيمة الخصم")}
        <input
          class="input"
          type="number"
          min={0}
          step="0.01"
          max={discount.type === "Percentage" ? 100 : undefined}
          required
          value={discount.value}
          onInput={(e) => setDiscount({ ...discount, value: Number(e.currentTarget.value) })}
        />
      </label>
      {discount.value > 0 && (
        <label>
          {t("Reason", "السبب")}
          <input placeholder={t("Required", "مطلوب")}
            class="input"
            value={discount.reason}
            required
            onInput={(e) => setDiscount({ ...discount, reason: e.currentTarget.value })}
          />
        </label>
      )}
      <button class="button primary" disabled={discount.value > 0 && !discount.reason.trim()}>
        {t("Apply discount", "تطبيق الخصم")}
      </button>
    </form>
  );
}

function savedDiscount(
  doc: Pick<OrderDraft, "discount_type" | "discount_value" | "discount_reason">
): Discount {
  return {
    type: doc.discount_type || "Percentage",
    value: Number(doc.discount_value || 0),
    reason: doc.discount_reason || "",
  };
}

export function DiscountDialog({
  order,
  busy,
  lang,
  onClose,
  onSave,
}: DialogProps & { order: OrderDraft; busy: boolean; onSave: (draft: OrderDraft) => void }) {
  return (
    <OrderModal title={translator(lang)("Order discount", "خصم الطلب")} onClose={onClose} busy={busy}>
      <fieldset disabled={busy} class="modal-body activity-form">
        <DiscountFields
          initial={order.pendingDiscount || savedDiscount(order)}
          lang={lang}
          onApply={(discount) => onSave({ ...order, pendingDiscount: discount })}
        />
      </fieldset>
    </OrderModal>
  );
}
