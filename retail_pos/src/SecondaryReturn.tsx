import { useRef, useState } from "preact/hooks";
import { rpc, transactionId } from "./api";
import { ActivityDialog, Problem, errorText, useResource, type Translate } from "./SecondaryShared";

import { RetailApproval, type Prompt, type Delivery, type Proof } from "./RetailApproval";

interface ReturnLine {
  batches?: string[];
  serials?: string[];
  name: string;
  title: string;
  rate: number;
  warehouse?: string;
  qty: number;
  uom: string;
  must_be_whole_number: boolean;
}
interface ReturnContext {
  can_credit?: boolean;
  lines: ReturnLine[];
  refund_methods: { mode_of_payment: string }[];
  action_reasons?: { name: string; reason: string }[];
}
export function ReturnDialog({
  store,
  invoice,
  t,
  close,
  completed,
}: {
  store: string;
  invoice: string;
  t: Translate;
  close: () => void;
  completed: (name: string) => void;
}) {
  const context = useResource(
    () => rpc<ReturnContext>("rms.api.retail_activity.return_context", { store, invoice_name: invoice }),
    [store, invoice]
  );
  const lines = context.value?.lines || [];
  const [credit, setCredit] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState("");
  const [waste, setWaste] = useState(false);
  const [comment, setComment] = useState("");
  const [quote, setQuote] = useState<{
    refund_total: number;
    currency: string;
    receivable_reduction: number;
    customer_credit: number;
    refund_payment: number;
    loyalty_value?: number;
    loyalty_points?: number;
    payments: { mode_of_payment: string; amount: number }[];
  }>();
  const [approval, setApproval] = useState<Prompt>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const items = lines
    .filter((row) => Number(quantities[row.name]) > 0)
    .map((row) => ({
      source_pos_invoice_item: row.name,
      qty: Number(quantities[row.name]),
      is_waste: Number(waste),
    }));
  const mode = method || context.value?.refund_methods[0]?.mode_of_payment || "";

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function submit(proof?: Proof) {
    const args = {
      source_pos_invoice: invoice,
      items,
      action_reason: reason,
      return_outcome: credit ? "Customer Credit" : "Refund",
    };
    if (!quote) {
      setQuote(await rpc("preview_pos_return", { ...args, preferred_method: mode }));
    } else {
      const payload = {
        ...args,
        payments: quote.payments,
        expected_reduction: quote.receivable_reduction,
        comment,
      };
      const request = transactionId(store + ":return", payload);
      const result = await rpc<Prompt | Delivery | {name: string}>("request_pos_return", {
        ...payload,
        request_id: request.id,
        retail_approval_request: proof || {},
      });
      if ("requires_manager_authorization" in result) {
        setApproval(result);
      } else if ("delivered_to" in result) {
        return result;
      } else {
        request.completed();
        completed(result.name);
      }
    }
  }
  if (approval) return <RetailApproval t={t} close={() => setApproval(undefined)} step={{prompt: approval,
    title: t("Authorize return", "اعتماد المرتجع"), submit}}/>;
  return (
    <ActivityDialog
      title={t("Return invoice", "إرجاع الفاتورة") + " · " + invoice}
      close={close}
      busy={busy}
    >
      <form
        class="modal-body activity-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {await submit();});
        }}
      >
        {context.error && <Problem t={t} message={context.error} retry={context.reload} />}
        {!context.value && !context.error && (
          <p>{t("Loading returnable items…", "جارٍ تحميل الأصناف المتاحة للإرجاع…")}</p>
        )}
        {context.value && !lines.length && (
          <p>
            {t(
              "This invoice has no returnable items.",
              "لا تحتوي هذه الفاتورة على أصناف متاحة للإرجاع."
            )}
          </p>
        )}
        {lines.length > 0 && (
          <>
            <fieldset disabled={busy || !!quote} class="activity-form">
              <button
                type="button"
                class="secondary-button"
                onClick={() =>
                  setQuantities(Object.fromEntries(lines.map((r) => [r.name, String(r.qty)])))
                }
              >
                {t("Return all remaining items", "إرجاع كل الأصناف المتاحة")}
              </button>
              {lines.map((row) => (
                <label class="activity-return-line" key={row.name}>
                  <span>
                    {row.title}
                    {!!row.batches?.length && <small>{t("Batch", "التشغيلة")} · {row.batches.join(", ")}</small>}
                    {!!row.serials?.length && <small>{t("Serial", "الرقم المسلسل")} · {row.serials.join(", ")}</small>}
                    <small>
                      {row.qty} {row.uom} · {t("available", "متاح")} · {t("Unit price", "سعر الوحدة")} {Number(row.rate).toFixed(2)}{row.warehouse && " · " + row.warehouse}
                    </small>
                  </span>
                  <input
                    type="number"
                    min="0"
                    max={row.qty}
                    step={row.must_be_whole_number ? "1" : "any"}
                    value={quantities[row.name] || ""}
                    placeholder="0"
                    onInput={(e) => setQuantities({ ...quantities, [row.name]: e.currentTarget.value })}
                  />
                </label>
              ))}
              <label class="secondary-field">
                <span>{t("Return reason", "سبب المرتجع")}</span>
                <select required value={reason} onChange={(e) => setReason(e.currentTarget.value)}>
                  <option value="">{t("Choose a reason", "اختَر السبب")}</option>
                  {(context.value?.action_reasons || []).map((row) => (
                    <option key={row.name} value={row.name}>
                      {row.reason}
                    </option>
                  ))}
                </select>
              </label>
              {context.value?.can_credit && (
                <label>
                  <input
                    type="checkbox"
                    checked={credit}
                    onChange={(e) => setCredit(e.currentTarget.checked)}
                  />{" "}
                  {t("Issue customer credit", "إصدار رصيد دائن للعميل")}
                </label>
              )}
              {!credit && !!context.value?.refund_methods.length && (
                <label class="secondary-field">
                  <span>{t("Preferred refund method", "طريقة الرد المفضلة")}</span>
                  <select required value={mode} onChange={(e) => setMethod(e.currentTarget.value)}>
                    {context.value?.refund_methods.map((row) => (
                      <option key={row.mode_of_payment}>{row.mode_of_payment}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={waste}
                  onChange={(e) => setWaste(e.currentTarget.checked)}
                />{" "}
                {t("Record as waste", "تسجيل كهالك")}
              </label>
              <label class="secondary-field">
                <span>{t("Note", "ملاحظة")}</span>
                <textarea
                  value={comment}
                  maxLength={1000}
                  rows={2}
                  onInput={(e) => setComment(e.currentTarget.value)}
                />
              </label>
            </fieldset>
            {quote && (
              <strong>
                {t("Refund total", "إجمالي مبلغ الرد")} · {quote.refund_total} {quote.currency}
              </strong>
            )}
            {quote && (
              <div>
                {t("Debt reduction", "تخفيض المديونية")} · {quote.receivable_reduction} {quote.currency}
                <br />
                {t("Customer credit", "رصيد دائن")} · {quote.customer_credit} {quote.currency}
                <br />
                {t("Tender refund", "المبلغ المردود")} · {quote.refund_payment} {quote.currency}
                {!!(quote.loyalty_value || quote.loyalty_points) && <div>{t("Loyalty restored", "نقاط الولاء المستردة")} · {quote.loyalty_points} {t("points", "نقطة")} · {quote.loyalty_value} {quote.currency}</div>}
                {quote.payments.map((p) => (
                  <div key={p.mode_of_payment}>
                    {p.mode_of_payment} · {p.amount} {quote.currency}
                  </div>
                ))}
              </div>
            )}
            {error && <Problem t={t} message={error} />}
            <div class="modal-actions">
              {quote && (
                <button
                  type="button"
                  class="button secondary"
                  disabled={busy}
                  onClick={() => {
                    setQuote(undefined);
                    setApproval(undefined);
                    setError("");
                  }}
                >
                  {t("Edit", "تعديل")}
                </button>
              )}
              <button
                class="button primary"
                disabled={
                  busy ||
                  !items.length ||
                  !reason
                }
              >
                {quote ? t("Confirm return", "تأكيد المرتجع") : t("Preview refund", "مراجعة مبلغ الرد")}
              </button>
            </div>
          </>
        )}
      </form>
    </ActivityDialog>
  );
}
