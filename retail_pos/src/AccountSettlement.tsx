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
  const receipt = source.type === "Receipt";
  const allocations = Object.fromEntries(
    account.invoices
      .filter((row) => Number(lines[row.name]) > 0)
      .map((row) => [row.name, Number(lines[row.name])])
  );
  const applied = Object.values(allocations).reduce((n, value) => n + Math.round(value * 100), 0) / 100;
  const available = receipt ? Number(received) : source.available;
  const remaining = Math.round((available - applied) * 100) / 100;
  return (
    <form
      class="order-fields"
      onSubmit={async (e) => {
        e.preventDefault();
        if (lock.current || applied <= 0 || remaining < 0) return;
        lock.current = true;
        setBusy(true);
        setError("");
        try {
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
        {account.invoices.map((row) => (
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
        <p aria-live="polite">
          {t("Allocated", "المخصص")} {applied.toFixed(2)} {account.currency} ·{" "}
          {t("Unallocated", "غير المخصص")} {remaining.toFixed(2)} {account.currency}
        </p>
        {error && (
          <p role="alert" class="order-error">
            {error}
          </p>
        )}
        <button class="button primary" disabled={busy || applied <= 0 || remaining < 0}>
          {t("Post settlement", "ترحيل التسوية")}
        </button>
      </fieldset>
    </form>
  );
}
