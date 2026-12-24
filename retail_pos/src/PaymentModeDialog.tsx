import { useState } from "preact/hooks";
import { rpc } from "./api";
import { shortInvoice } from "./routes";
import { ActivityDialog, Problem, errorText, useResource, type Translate } from "./SecondaryShared";

interface PaymentContext {
  currency: string;
  change: number;
  payments: { name: string; mode_of_payment: string; amount: number }[];
  methods: string[];
}

export function PaymentModeDialog({ store, invoice, t, close, completed }: {
  store: string;
  invoice: string;
  t: Translate;
  close: () => void;
  completed: () => void;
}) {
  const context = useResource(
    () => rpc<PaymentContext>("rms.api.retail_activity.payment_context", { store, invoice_name: invoice }),
    [store, invoice]
  );
  const [chosen, choose] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rows = context.value?.payments || [];
  const changes = rows
    .filter((row) => chosen[row.name] && chosen[row.name] !== row.mode_of_payment)
    .map((row) => ({ name: row.name, mode_of_payment: chosen[row.name] }));

  async function save() {
    setBusy(true);
    setError("");
    try {
      await rpc("rms.api.retail_activity.change_payment", { store, invoice_name: invoice, payments: changes });
      completed();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  return (
    <ActivityDialog title={t("Change mode of payment", "تغيير طريقة الدفع") + " · " + shortInvoice(invoice)} close={close} busy={busy}>
      <form class="modal-body activity-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {context.error && <Problem t={t} message={context.error} retry={context.reload} />}
        {!context.value && !context.error && <p role="status">{t("Loading invoice…", "جارٍ تحميل الفاتورة…")}</p>}
        {rows.map((row) => (
          <label class="secondary-field" key={row.name}>
            <span>{row.mode_of_payment} · <bdi>{row.amount.toFixed(2)} {context.value!.currency}</bdi></span>
            <select disabled={busy} value={chosen[row.name] || row.mode_of_payment}
              onChange={(e) => choose({ ...chosen, [row.name]: e.currentTarget.value })}>
              {[...new Set([row.mode_of_payment, ...context.value!.methods])].map((method) => <option key={method}>{method}</option>)}
            </select>
          </label>
        ))}
        {!!context.value?.change && (
          <small>{t("Change given in cash", "الباقي المدفوع نقدًا")} · {context.value.change.toFixed(2)} {context.value.currency}</small>
        )}
        {error && <Problem t={t} message={error} />}
        {context.value && (
          <div class="modal-actions">
            <button class="button primary" disabled={busy || !changes.length}>{t("Save", "حفظ")}</button>
          </div>
        )}
      </form>
    </ActivityDialog>
  );
}
