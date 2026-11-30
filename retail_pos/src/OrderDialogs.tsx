import "./order-dialogs.css";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { rpc } from "./api";
import { Icon } from "./Icon";
import {
  roundPayable,
  getConfig,
  loadOrder,
  makeLine,
  type CartLine,
  type Discount,
  type GuestCheck,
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
}) {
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
  return (
    <div
      class="modal-overlay"
      onClick={(e) => {
        if (!props.busy && e.target === e.currentTarget) props.onClose();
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
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (!props.busy) props.onClose();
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
          <button
            type="button"
            class="icon-button"
            disabled={props.busy}
            aria-label="Close / إغلاق"
            onClick={props.onClose}
          >
            <Icon name="x" />
          </button>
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
}: DialogProps & {
  config: ProductConfig;
  context: OrderContext;
  currency: string;
  onAdd: (line: CartLine) => void;
}) {
  const t = translator(lang);
  const [path, setPath] = useState([config]);
  const [modifiers, setModifiers] = useState<Modifier[]>([]);
  const [qty, setQty] = useState("1");
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const leaf = path[path.length - 1];
  const choose = async (depth: number, name: string) => {
    const branch = path.slice(0, depth + 1);
    setPath(branch);
    setModifiers([]);
    setError("");
    if (!name) return;
    setLoading(true);
    try {
      setPath([...branch, await getConfig(name, context)]);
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
    validGroups &&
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
                leaf,
                path.length > 1 ? config.name : undefined,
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
        <label>
          {t("Quantity", "الكمية")}
          <input
            class="input"
            type="number"
            min={leaf.must_be_whole_number ? 1 : 0.000001}
            step={leaf.must_be_whole_number ? 1 : "any"}
            required
            value={qty}
            onInput={(e) => setQty(e.currentTarget.value)}
          />
        </label>
        <label>
          {t("Item note", "ملاحظة الصنف")}
          <input class="input" value={notes} onInput={(e) => setNotes(e.currentTarget.value)} />
        </label>
        <ErrorText error={error} />
        <button class="button primary" disabled={!valid}>
          {loading ? t("Loading…", "جارٍ التحميل…") : t("Add to order", "أضف إلى الطلب")}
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
      <label>
        {t("Discount type", "نوع الخصم")}
        <select
          class="input"
          value={discount.type}
          onChange={(e) => setDiscount({ ...discount, type: e.currentTarget.value as Discount["type"] })}
        >
          <option value="Percentage">{t("Percentage", "نسبة مئوية")}</option>
          <option value="Amount">{t("Amount", "مبلغ")}</option>
        </select>
      </label>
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
          <input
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
  lang,
  onClose,
  onSave,
}: DialogProps & { order: OrderDraft; onSave: (draft: OrderDraft) => void }) {
  return (
    <OrderModal title={translator(lang)("Order discount", "خصم الطلب")} onClose={onClose}>
      <div class="modal-body">
        <DiscountFields
          initial={order.pendingDiscount || savedDiscount(order)}
          lang={lang}
          onApply={(discount) => onSave({ ...order, pendingDiscount: discount })}
        />
      </div>
    </OrderModal>
  );
}

export interface PaymentResult {
  pos_invoice: string;
  status: string;
  change_amount?: number;
  grand_total?: number;
  paid_total?: number;
}
interface PaymentMethod {
  mode_of_payment: string;
  default?: boolean | number;
  type?: string;
}
interface Preview {
  grand_total: number;
  discount_amount: number;
  requires_manager_approval?: boolean;
  approved_by?: string;
  approvers?: { user: string; full_name: string }[];
}
type PaymentProps = DialogProps & {
  order: OrderDraft;
  methods: PaymentMethod[];
  currency: string;
  rounding?: string;
  canDiscount?: boolean;
  initialDiscountOpen?: boolean;
  onPaid: (result: PaymentResult) => void;
  onUpdated?: (order: OrderDraft) => void;
};

function SplitGuests({
  order,
  lang,
  onSave,
  disabled,
}: {
  order: OrderDraft;
  lang?: string;
  disabled: boolean;
  onSave: (checks: { guest_name: string; items: { name: string; qty: number }[] }[]) => void;
}) {
  const t = translator(lang);
  const [names, setNames] = useState([t("Guest 1", "ضيف 1"), t("Guest 2", "ضيف 2")]);
  const [quantities, setQuantities] = useState<Record<string, string[]>>({});
  const rows = order.lines;
  const values = (line: CartLine) =>
    quantities[line.key] || names.map((_, i) => (i === 0 ? String(line.qty) : ""));
  const valid =
    names.every((n) => n.trim()) &&
    new Set(names.map((n) => n.trim().toLowerCase())).size === names.length &&
    rows.every((line) => {
      const amounts = values(line).map(Number);
      return (
        amounts.every((q) => q >= 0 && Number.isFinite(q) && (!line.whole || Number.isInteger(q))) &&
        Math.abs(amounts.reduce((sum, n) => sum + n, 0) - line.qty) < 0.000001
      );
    }) &&
    names.every((_, i) => rows.some((line) => Number(values(line)[i]) > 0));
  return (
    <form
      class="modal-body order-fields"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid)
          onSave(
            names.map((name, i) => ({
              guest_name: name.trim(),
              items: rows
                .map((line) => ({ name: line.order_item_name!, qty: Number(values(line)[i] || 0) }))
                .filter((item) => item.qty > 0),
            }))
          );
      }}
    >
      <div class="check-allocation">
        <table>
          <thead>
            <tr>
              <th>{t("Item", "الصنف")}</th>
              {names.map((name, i) => (
                <th key={i}>
                  <input
                    class="input"
                    aria-label={t("Guest name", "اسم الضيف")}
                    required
                    value={name}
                    onInput={(e) =>
                      setNames(names.map((old, index) => (index === i ? e.currentTarget.value : old)))
                    }
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((line) => (
              <tr key={line.key}>
                <th>
                  {line.title}
                  <small> × {line.qty}</small>
                </th>
                {names.map((name, i) => (
                  <td key={i}>
                    <input
                      class="input"
                      aria-label={`${name} · ${line.title}`}
                      type="number"
                      min="0"
                      max={line.qty}
                      step={line.whole ? 1 : "any"}
                      value={values(line)[i] || ""}
                      placeholder="0"
                      onInput={(e) => {
                        const next = [...values(line)];
                        next[i] = e.currentTarget.value;
                        setQuantities({ ...quantities, [line.key]: next });
                      }}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {names.length < 10 && (
        <button
          type="button"
          class="button secondary"
          disabled={disabled}
          onClick={() => setNames([...names, `${t("Guest", "ضيف")} ${names.length + 1}`])}
        >
          {t("Add guest", "إضافة ضيف")}
        </button>
      )}
      {names.length > 2 && (
        <button
          type="button"
          class="button secondary"
          disabled={disabled}
          onClick={() => {
            setQuantities(
              Object.fromEntries(
                Object.entries(quantities).map(([key, values]) => [
                  key,
                  values.slice(0, names.length - 1),
                ])
              )
            );
            setNames(names.slice(0, -1));
          }}
        >
          {t("Remove last guest", "حذف آخر ضيف")}
        </button>
      )}
      <button class="button primary" disabled={disabled || !valid}>
        {t("Save guest checks", "حفظ حسابات الضيوف")}
      </button>
    </form>
  );
}

export function PaymentDialog(props: PaymentProps) {
  const [order, setOrder] = useState(props.order);
  const [guestId, setGuestId] = useState("");
  const [split, setSplit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const splitLock = useRef(false);
  const t = translator(props.lang);
  const guests = (order.guest_checks || []).filter((check) => check.status === "Open");
  const guest = guests.find((check) => check.name === guestId) || guests[0];
  function update(next: OrderDraft) {
    setOrder(next);
    props.onUpdated?.(next);
  }
  if (split)
    return (
      <OrderModal
        title={t("Split guest checks", "تقسيم حسابات الضيوف")}
        busy={saving}
        onClose={() => setSplit(false)}
      >
        <SplitGuests
          order={order}
          lang={props.lang}
          disabled={saving}
          onSave={async (checks) => {
            if (splitLock.current) return;
            splitLock.current = true;
            setSaving(true);
            setError("");
            try {
              await rpc("save_guest_check_allocations", {
                order_name: order.name,
                guest_checks: checks,
              });
              update(await loadOrder(order.name!));
              setSplit(false);
            } catch (e) {
              setError(message(e));
            } finally {
              splitLock.current = false;
              setSaving(false);
            }
          }}
        />
        <ErrorText error={error} />
      </OrderModal>
    );
  return (
    <Tender
      key={`${order.modified}-${guest?.name || ""}`}
      {...props}
      order={order}
      guest={guest}
      guests={guests}
      notice={notice}
      onChanged={() =>
        setNotice(
          t(
            "Order updated. Review the new balance before charging.",
            "تم تحديث الطلب. راجع المبلغ قبل التحصيل."
          )
        )
      }
      onGuest={setGuestId}
      onSplit={() => {
        setError("");
        setSplit(true);
      }}
      onUpdated={update}
    />
  );
}

function Tender({
  order,
  guest,
  guests,
  onGuest,
  onSplit,
  notice,
  onChanged,
  methods: sourceMethods,
  currency,
  rounding,
  lang,
  onClose,
  onPaid,
  onUpdated,
  canDiscount,
  initialDiscountOpen,
}: PaymentProps & {
  guest?: GuestCheck;
  guests: GuestCheck[];
  notice: string;
  onChanged: () => void;
  onGuest: (id: string) => void;
  onSplit: () => void;
}) {
  const t = translator(lang);
  const methods = sourceMethods.filter((m) => m.mode_of_payment !== "RMS Reservation Deposit");
  const defaultMethod = (methods.find((m) => m.default) || methods[0])?.mode_of_payment || "";
  const [method, setMethod] = useState(defaultMethod);
  const [multi, setMulti] = useState(false);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [discount, setDiscount] = useState<Discount | undefined>(
    guest ? undefined : order.pendingDiscount
  );
  const [editing, setEditing] = useState(!!initialDiscountOpen);
  const [preview, setPreview] = useState<Preview>();
  const [approver, setApprover] = useState("");
  const [code, setCode] = useState("");
  const [approvalCode, setApprovalCode] = useState("");
  const [requested, setRequested] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const guard = useRef(false);
  const total = roundPayable(
    Number(preview?.grand_total ?? guest?.grand_total ?? order.grand_total ?? 0),
    rounding
  );
  const deposit = Math.min(total, Number(order.reservation_deposit_balance || 0));
  const due = Number((total - deposit).toFixed(2));
  const singleAmount = amounts[method] ?? String(due);
  const tenders = (
    multi
      ? methods.map((row) => ({
          mode_of_payment: row.mode_of_payment,
          amount: Number(amounts[row.mode_of_payment] || 0),
        }))
      : [{ mode_of_payment: method, amount: Number(singleAmount) }]
  ).filter((row) => row.amount > 0);
  const tendered = Number(tenders.reduce((sum, row) => sum + row.amount, 0).toFixed(2));
  const sufficient = tendered >= due && !!methods.length;
  const needsApproval = !!preview?.requires_manager_approval && !preview.approved_by;
  const discountArgs = discount
    ? { discount_type: discount.type, discount_value: discount.value, discount_reason: discount.reason }
    : {};
  const orderArgs = { order_name: order.name, ...(guest ? { guest_check_name: guest.name } : {}) };
  const previewArgs = { ...orderArgs, ...discountArgs };
  const [previewRetry, setPreviewRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    setApprovalCode("");
    setPreview(undefined);
    setRequested(false);
    setCode("");
    setApprover("");
    if (!discount) return;
    rpc<Preview>("preview_order_discount", previewArgs)
      .then((result) => {
        if (alive) {
          setPreview(result);
          setApprover(result.approvers?.[0]?.user || "");
        }
      })
      .catch((e) => {
        if (alive) setError(message(e));
      });
    return () => {
      alive = false;
    };
  }, [discount, previewRetry]);
  async function run(operation: () => Promise<void>) {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (e) {
      setError(message(e));
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  function resetAmounts() {
    setAmounts({});
    setMulti(false);
  }
  async function pay() {
    let result: PaymentResult;
    try {
      const response = await rpc<PaymentResult | { conflict: true }>("rms.api.retail_register.settle", {
        ...orderArgs,
        expected_modified: order.modified,
        payments: tenders,
        deposit_amount: deposit,
        ...discountArgs,
        ...(approvalCode
          ? { discount_approval_code: approvalCode, discount_approval_approver: approver }
          : {}),
      });
      if ("conflict" in response) {
        const fresh = await loadOrder(order.name!);
        if (fresh.status === "Paid" && fresh.pos_invoice) {
          onPaid({ status: "Paid", pos_invoice: fresh.pos_invoice });
          return;
        }
        if (fresh.status === "Cancelled")
          throw new Error(t("This order was cancelled.", "تم إلغاء هذا الطلب."));
        onUpdated?.({ ...fresh, pendingDiscount: guest ? undefined : discount });
        onChanged();
        return;
      }
      result = response;
    } catch (failure) {
      // The invoice can commit before the HTTP response reaches the cashier.
      const fresh = await loadOrder(order.name!).catch(() => undefined);
      if (fresh?.status === "Paid" && fresh.pos_invoice) {
        onPaid({ status: "Paid", pos_invoice: fresh.pos_invoice });
        return;
      }
      if (
        guest &&
        fresh?.guest_checks?.some((check) => check.name === guest.name && check.status === "Paid")
      ) {
        onUpdated?.(fresh);
        return;
      }
      throw failure;
    }
    if (!guest || (result.status === "Paid" && guests.length === 1)) {
      onPaid(result);
      return;
    }
    const fresh = await loadOrder(order.name!);
    if (fresh.status === "Paid") onPaid(result);
    else onUpdated?.(fresh);
  }
  const valid =
    sufficient &&
    !busy &&
    (!discount || !!preview) &&
    !needsApproval &&
    (multi ? Object.values(amounts) : [singleAmount]).every(
      (raw) => Number.isFinite(Number(raw)) && Number(raw) >= 0
    );
  return (
    <OrderModal
      title={editing ? t("Order discount", "خصم الطلب") : t("Complete the sale", "إتمام البيع")}
      subtitle={editing ? order.name : t("One last step. You’re all set.", "خطوة أخيرة، وكل شيء جاهز.")}
      onClose={editing ? () => setEditing(false) : onClose}
      busy={busy}
      className="checkout-modal"
    >
      {editing ? (
        <div class="modal-body">
          <DiscountFields
            lang={lang}
            initial={discount || savedDiscount(guest || order)}
            onApply={(next) => {
              setPreview(undefined);
              setDiscount(next);
              setError("");
              setEditing(false);
              resetAmounts();
            }}
          />
        </div>
      ) : (
        <>
          {notice && (
            <p role="status" class="order-guest-label">
              {notice}
            </p>
          )}
          {guest && (
            <label class="order-guest-label">
              {t("Guest check", "حساب الضيف")}
              <select
                class="input"
                value={guest.name}
                disabled={busy}
                onChange={(e) => onGuest(e.currentTarget.value)}
              >
                {guests.map((row) => (
                  <option key={row.name} value={row.name}>
                    {row.guest_name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div class="payment-total">
            <span>{t("Total to pay", "المبلغ المطلوب")}</span>
            <strong dir="ltr">
              {number(due)} <small>{currency}</small>
            </strong>
            <div>
              {guest
                ? guest.guest_name
                : `${Number(order.lines.reduce((sum, row) => sum + row.qty, 0).toFixed(6))} ${t(
                    "items",
                    "قطع"
                  )}`}
              <span>·</span>
              {order.customer}
            </div>
            {deposit > 0 && (
              <small>
                {t("Reservation deposit", "عربون الحجز")} {number(deposit)} {currency}
              </small>
            )}
            {!!preview?.discount_amount && (
              <small>
                {t("Discount", "الخصم")} {number(preview.discount_amount)} {currency}
              </small>
            )}
          </div>
          <div class="payment-methods order-payment-methods">
            {methods.map((row) => (
              <button
                key={row.mode_of_payment}
                class={!multi && row.mode_of_payment === method ? "selected" : ""}
                disabled={busy}
                onClick={() => {
                  setMethod(row.mode_of_payment);
                  resetAmounts();
                }}
              >
                <Icon
                  name={row.type === "Cash" ? "banknote" : row.type === "Bank" ? "creditcard" : "wallet"}
                />
                {row.mode_of_payment}
                {!multi && method === row.mode_of_payment && <Icon name="check" size={15} />}
              </button>
            ))}
          </div>
          {multi ? (
            <div class="order-fields order-guest-label">
              {methods.map((row) => (
                <label key={row.mode_of_payment}>
                  {row.mode_of_payment}
                  <input
                    type="number"
                    class="input"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={amounts[row.mode_of_payment] ?? ""}
                    placeholder="0"
                    onInput={(e) =>
                      setAmounts({ ...amounts, [row.mode_of_payment]: e.currentTarget.value })
                    }
                  />
                </label>
              ))}
            </div>
          ) : (
            <>
              <label class="field-label" for="retail-received">
                {t("Amount received", "المبلغ المستلم")}
              </label>
              <div class="money-input">
                <input
                  id="retail-received"
                  data-autofocus
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={singleAmount}
                  onInput={(e) => setAmounts({ [method]: e.currentTarget.value })}
                />
                <span>{currency}</span>
              </div>
              <div class="quick-amounts">
                {[...new Set([due, ...[100, 500, 1000].map((n) => Math.ceil(due / n) * n)])].map(
                  (n, i) => (
                    <button key={n} onClick={() => setAmounts({ [method]: String(n) })}>
                      {i ? number(n) : t("Exact amount", "المبلغ بالضبط")}
                    </button>
                  )
                )}
              </div>
            </>
          )}
          <div class={`change-due ${sufficient ? "" : "insufficient"}`}>
            <span>
              {sufficient
                ? t("Change to return", "الباقي للعميل")
                : t("Remaining amount", "المبلغ المتبقي")}
            </span>
            <strong dir="ltr">
              {number(Math.abs(tendered - due))} {currency}
            </strong>
          </div>
          <div class="order-checkout-tools">
            {methods.length > 1 && (
              <button
                disabled={busy}
                onClick={() => {
                  setMulti(!multi);
                  setAmounts({});
                }}
              >
                {multi ? t("Single tender", "طريقة دفع واحدة") : t("Split tender", "تقسيم الدفع")}
              </button>
            )}
            {canDiscount && (
              <button disabled={busy} onClick={() => setEditing(true)}>
                {t("Discount", "خصم")}
              </button>
            )}
            {!guest && order.lines.length > 1 && !discount?.value && (
              <button disabled={busy} onClick={onSplit}>
                {t("Guest checks", "حسابات الضيوف")}
              </button>
            )}
          </div>
          {needsApproval && (
            <div class="order-fields order-guest-label">
              <label>
                {t("Manager approval", "اعتماد المدير")}
                <select
                  class="input"
                  value={approver}
                  onChange={(e) => {
                    setApprover(e.currentTarget.value);
                    setRequested(false);
                    setCode("");
                  }}
                >
                  {preview?.approvers?.map((row) => (
                    <option key={row.user} value={row.user}>
                      {row.full_name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                class="button secondary"
                disabled={busy || !approver}
                onClick={() =>
                  void run(async () => {
                    await rpc("request_pos_discount_approval_code", {
                      ...previewArgs,
                      approver,
                      expected_modified: order.modified,
                      resend: requested ? 1 : 0,
                    });
                    setRequested(true);
                  })
                }
              >
                {requested
                  ? t("Resend code", "إعادة إرسال الرمز")
                  : t("Request approval code", "طلب رمز الاعتماد")}
              </button>
              <label>
                {t("Approval code", "رمز الاعتماد")}
                <input
                  class="input"
                  autoComplete="off"
                  inputMode="numeric"
                  value={code}
                  onInput={(e) => setCode(e.currentTarget.value)}
                />
              </label>
              <button
                class="button secondary"
                disabled={busy || !approver || !code.trim()}
                onClick={() =>
                  void run(async () => {
                    const result = await rpc<Preview>("preview_order_discount", {
                      ...previewArgs,
                      approval_code: code.trim(),
                      approval_approver: approver,
                    });
                    setPreview(result);
                    if (result.approved_by) setApprovalCode(code.trim());
                  })
                }
              >
                {t("Verify approval", "التحقق من الاعتماد")}
              </button>
            </div>
          )}
          <ErrorText error={error} />
          {discount && !preview && error && (
            <button
              class="button secondary order-guest-label"
              onClick={() => {
                setError("");
                setPreviewRetry((n) => n + 1);
              }}
            >
              {t("Retry discount preview", "إعادة معاينة الخصم")}
            </button>
          )}
          <button class="button primary complete-sale" disabled={!valid} onClick={() => void run(pay)}>
            <Icon name="check" />
            {busy ? t("Processing…", "جارٍ التنفيذ…") : t("Confirm payment", "تأكيد الدفع")}
            <span dir="ltr">
              {number(due)} {currency}
            </span>
          </button>
        </>
      )}
    </OrderModal>
  );
}
