import { useRef, useState } from "preact/hooks";
import { rpc, transactionId } from "./api";
import { errorText, Problem, useResource, type Translate } from "./SecondaryShared";

type Balance = { name: string; outstanding_amount: number; due_date: string };
type Account = {
  invoices: Balance[];
  credits: Balance[];
  advances: { name: string; unallocated_amount: number }[];
  currency: string;
  methods: string[];
  can_receive: boolean;
  can_reconcile: boolean;
  write_off_limit: number;
  write_off_invoices: string[];
};

const api = "rms.api.retail_credit.";

export function AccountSettlement({
  store,
  customer,
  t,
  onPosted,
}: {
  store: string;
  customer: string;
  t: Translate;
  onPosted: (document: string) => void;
}) {
  const data = useResource(() => rpc<Account>(api + "balances", { store, customer }), [store, customer]);
  const [selected, setSelected] = useState("");
  const [writeOffInvoice, setWriteOffInvoice] = useState("");
  const [writeOffReason, setWriteOffReason] = useState("");
  const [method, setMethod] = useState("");
  const [received, setReceived] = useState("");
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  if (data.error) return <Problem t={t} message={data.error} retry={data.reload} />;
  const account = data.value;
  if (!account) return <p role="status">{t("Loading balances…", "جارٍ تحميل الأرصدة…")}</p>;
  if (!account.invoices.length) return <p>{t("No open invoices.", "لا توجد فواتير مستحقة.")}</p>;
  const sources = [
    ...(account.can_receive && account.methods.length
      ? [{ type: "Receipt", name: "", available: 0, label: t("New receipt", "تحصيل جديد") }]
      : []),
    ...(account.write_off_invoices?.length ? [{type:"Write Off", name:"", available:0, label:t("Write off small balance","شطب رصيد متبقٍ")}] : []),
    ...(account.can_reconcile
      ? [
          ...account.credits.map((row) => ({
            type: "Sales Invoice",
            name: row.name,
            available: -row.outstanding_amount,
            label: t("Credit note", "إشعار دائن"),
          })),
          ...account.advances.map((row) => ({
            type: "Payment Entry",
            name: row.name,
            available: row.unallocated_amount,
            label: t("Advance", "دفعة مقدمة"),
          })),
        ]
      : []),
  ];
  const source = sources.find((row) => row.type + "/" + row.name === selected) || sources[0];
  if (!source) return <p>{t("No settlement sources available.", "لا توجد مصادر تسوية متاحة.")}</p>;
  const paymentMethod = method || account.methods[0];
  const writingOff = source.type === "Write Off";
  const eligible = account.invoices.filter(row => account.write_off_invoices?.includes(row.name));
  const residual = eligible.find(row => row.name === writeOffInvoice) || eligible[0];
  const receipt = source.type === "Receipt";
  const allocations = Object.fromEntries(
    account.invoices
      .filter((row) => Number(lines[row.name]) > 0)
      .map((row) => [row.name, Number(lines[row.name])])
  );
  const applied = Object.values(allocations).reduce((n, value) => n + Math.round(value * 100), 0) / 100;
  const available = receipt ? Number(received) : source.available;
  const remaining = Math.round((available - applied) * 100) / 100;
  const ready = writingOff ? !!residual && !!writeOffReason.trim() : applied > 0 && remaining >= 0;
  return (
    <form
      class="order-fields"
      onSubmit={async (e) => {
        e.preventDefault();
        if (lock.current || !ready) return;
        lock.current = true;
        setBusy(true);
        setError("");
        try {
          if (writingOff) {
            const args = {store, customer, invoice:residual.name, amount:residual.outstanding_amount, reason:writeOffReason.trim()};
            const request = transactionId("write-off", args);
            const result = await rpc<{document:string}>("rms.api.retail_writeoff.post", {...args, request_id:request.id});
            request.completed();
            onPosted(result.document);
            return;
          }
          const args = {
            store,
            customer,
            allocations,
            source_type: source.type,
            source_name: source.name,
            amount: receipt ? available : applied,
            mode_of_payment: receipt ? paymentMethod : "",
            reference: receipt ? reference.trim() : "",
          };
          const request = transactionId("settlement", args);
          const result = await rpc<{ document: string }>(api + "settle", {
            ...args,
            request_id: request.id,
          });
          request.completed();
          onPosted(result.document);
        } catch (e) {
          setError(errorText(e));
        } finally {
          lock.current = false;
          setBusy(false);
        }
      }}
    >
      <fieldset class="order-fields" disabled={busy}>
        <legend>{t("Settle invoices", "تسوية الفواتير")}</legend>
        <label>
          {t("Settlement source", "مصدر التسوية")}
          <select
            class="input"
            value={source.type + "/" + source.name}
            onChange={(e) => setSelected(e.currentTarget.value)}
          >
            {sources.map((row) => (
              <option key={row.type + row.name} value={row.type + "/" + row.name}>
                {row.label}
                {row.name &&
                  " · " + row.name + " · " + row.available.toFixed(2) + " " + account.currency}
              </option>
            ))}
          </select>
        </label>
        {receipt && (
          <>
            <label>
              {t("Payment method", "طريقة الدفع")}
              <select
                class="input"
                value={paymentMethod}
                onChange={(e) => setMethod(e.currentTarget.value)}
              >
                {account.methods.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            </label>
            <label>
              {t("Amount received", "المبلغ المستلم")} ({account.currency})
              <input
                class="input"
                type="number"
                required
                min="0.01"
                step="0.01"
                value={received}
                onInput={(e) => setReceived(e.currentTarget.value)}
              />
            </label>
            <label>
              {t("Payment reference (optional)", "مرجع الدفع (اختياري)")}
              <input
                class="input"
                maxLength={140}
                value={reference}
                onInput={(e) => setReference(e.currentTarget.value)}
              />
            </label>
          </>
        )}
        {writingOff && residual && <>
          <label>{t("Invoice to write off", "الفاتورة المراد شطب رصيدها")}
            <select class="input" value={residual.name} onChange={e=>setWriteOffInvoice(e.currentTarget.value)}>
              {eligible.map(row=><option key={row.name} value={row.name}>{row.name} · {Number(row.outstanding_amount).toFixed(2)} {account.currency}</option>)}
            </select>
          </label>
          <small>{t("Write-off limit", "الحد الأقصى للشطب")} · {Number(account.write_off_limit).toFixed(2)} {account.currency}</small>
          <label>{t("Reason for write-off", "سبب شطب الرصيد")}
            <input class="input" required maxLength={140} value={writeOffReason} onInput={e=>setWriteOffReason(e.currentTarget.value)}/>
          </label>
        </>}
        {!writingOff && account.invoices.map((row) => (
          <label key={row.name}>
            {row.name} · {t("Due", "تاريخ الاستحقاق")} {row.due_date} ·{" "}
            {Number(row.outstanding_amount).toFixed(2)} {account.currency}
            <input
              class="input"
              aria-label={t("Allocate to ", "تخصيص إلى ") + row.name}
              type="number"
              placeholder="0.00"
              min="0"
              max={row.outstanding_amount}
              step="0.01"
              value={lines[row.name] || ""}
              onInput={(e) => setLines({ ...lines, [row.name]: e.currentTarget.value })}
            />
          </label>
        ))}
        {!writingOff && <p aria-live="polite">
          {t("Allocated", "المخصص")} {applied.toFixed(2)} {account.currency} ·{" "}
          {t("Unallocated", "غير المخصص")} {remaining.toFixed(2)} {account.currency}
        </p>}
        {error && (
          <p role="alert" class="order-error">
            {error}
          </p>
        )}
        <button class="button primary" disabled={busy || !ready}>
          {writingOff ? t("Write off balance", "تأكيد شطب الرصيد") + " · " + Number(residual.outstanding_amount).toFixed(2) + " " + account.currency : t("Post settlement", "ترحيل التسوية")}
        </button>
      </fieldset>
    </form>
  );
}
