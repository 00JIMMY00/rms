import { useRef, useState } from "preact/hooks";
import { rpc } from "./api";
import { ActivityDialog, Problem, errorText, useResource, type Translate } from "./SecondaryShared";

interface ReturnLine {
  name: string;
  title: string;
  qty: number;
  uom: string;
  must_be_whole_number: boolean;
}
interface ReturnContext {
  lines: ReturnLine[];
  refund_methods: { mode_of_payment: string }[];
  action_reasons?: { name: string; reason: string }[];
}
interface Result {
  name?: string;
  requires_manager_authorization?: boolean;
  approvers?: { user: string; full_name: string }[];
  operation_context?: unknown;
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
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState("");
  const [waste, setWaste] = useState(false);
  const [comment, setComment] = useState("");
  const [quote, setQuote] = useState<{ refund_total: number; currency: string }>();
  const [approval, setApproval] = useState<Result>();
  const [manager, setManager] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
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
  async function submit() {
    const args = { source_pos_invoice: invoice, items, action_reason: reason };
    if (!quote) {
      setQuote(await rpc("preview_pos_return", args));
    } else {
      const result = await rpc<Result>("request_pos_return", {
        ...args,
        payments: [{ mode_of_payment: mode, amount: quote.refund_total }],
        comment,
        approval_approver: manager || undefined,
        approval_code: code || undefined,
      });
      if (result.requires_manager_authorization) {
        setApproval(result);
        setManager(result.approvers?.[0]?.user || "");
      } else if (result.name) completed(result.name);
    }
  }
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
          void run(submit);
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
              {lines.map((row) => (
                <label class="activity-return-line" key={row.name}>
                  <span>
                    {row.title}
                    <small>
                      {row.qty} {row.uom} · {t("available", "متاح")}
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
              <label class="secondary-field">
                <span>{t("Refund method", "طريقة رد المبلغ")}</span>
                <select required value={mode} onChange={(e) => setMethod(e.currentTarget.value)}>
                  {context.value?.refund_methods.map((row) => (
                    <option key={row.mode_of_payment}>{row.mode_of_payment}</option>
                  ))}
                </select>
              </label>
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
            {approval && (
              <div class="activity-form">
                <label class="secondary-field">
                  <span>{t("Approval manager", "المدير المعتمد")}</span>
                  <select
                    value={manager}
                    onChange={(e) => {
                      setManager(e.currentTarget.value);
                      setCode("");
                      setSent(false);
                    }}
                  >
                    {approval.approvers?.map((row) => (
                      <option key={row.user} value={row.user}>
                        {row.full_name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  class="secondary-button"
                  disabled={busy || !manager}
                  onClick={() =>
                    void run(async () => {
                      await rpc("rms.pos_operation_approval.request_pos_operation_approval", {
                        operation_context: approval.operation_context,
                        approver: manager,
                        resend: Number(sent),
                      });
                      setSent(true);
                    })
                  }
                >
                  {sent
                    ? t("Resend approval code", "إعادة إرسال رمز الاعتماد")
                    : t("Request approval code", "طلب رمز الاعتماد")}
                </button>
                <label class="secondary-field">
                  <span>{t("Approval code", "رمز الاعتماد")}</span>
                  <input
                    autoComplete="off"
                    inputMode="numeric"
                    value={code}
                    onInput={(e) => setCode(e.currentTarget.value)}
                  />
                </label>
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
                    setManager("");
                    setCode("");
                    setSent(false);
                    setError("");
                  }}
                >
                  {t("Edit", "تعديل")}
                </button>
              )}
              <button
                class="button primary"
                disabled={
                  busy || !items.length || !reason || !mode || (!!approval && (!manager || !code))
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
