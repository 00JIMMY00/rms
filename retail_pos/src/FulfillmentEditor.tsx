import { useState } from "preact/hooks";
import { rpc } from "./api";
import { ActivityDialog, errorText, Problem, type Translate } from "./SecondaryShared";

type Review = {
  modified: string;
  items: { id: string; title: string; qty: number; uom: string }[];
  selling: boolean;
  addresses: { name: string; title: string }[];
  address?: string;
  rules: { name: string; label: string }[];
  rule?: string;
  total: number;
  currency: string;
};
export function FulfillmentEditor({
  store,
  kind,
  name,
  t,
  onSaved,
}: {
  store: string;
  kind: string;
  name: string;
  t: Translate;
  onSaved: () => void;
}) {
  const [opened, open] = useState(false),
    [busy, working] = useState(false);
  const [data, setData] = useState<Review>(),
    [error, fail] = useState("");
  const [quantities, setQty] = useState<Record<string, string>>({});
  const [address, setAddress] = useState(""),
    [rule, setRule] = useState("");
  async function load() {
    open(true);
    working(true);
    fail("");
    setData(undefined);
    try {
      const v = await rpc<Review>("rms.api.retail_fulfillment.review", { store, kind, name });
      setData(v);
      setQty(Object.fromEntries(v.items.map((r) => [r.id, String(r.qty)])));
      setAddress(v.address || "");
      setRule(v.rule || "");
    } catch (e) {
      fail(errorText(e));
    } finally {
      working(false);
    }
  }
  async function save() {
    if (!data || busy) return;
    working(true);
    fail("");
    try {
      await rpc("rms.api.retail_fulfillment.save", {
        store,
        kind,
        name,
        modified: data.modified,
        quantities,
        address,
        rule,
      });
      onSaved();
      open(false);
    } catch (e) {
      fail(errorText(e));
    } finally {
      working(false);
    }
  }
  return (
    <>
      <button class="button secondary" onClick={load}>
        {t("Edit fulfillment", "تعديل التنفيذ")}
      </button>
      {opened && (
        <ActivityDialog
          title={t("Edit fulfillment", "تعديل التنفيذ") + " · " + name}
          busy={busy}
          close={() => open(false)}
        >
          <form
            class="rd-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {!data && !error && <p role="status">{t("Loading draft…", "جار تحميل المسودة…")}</p>}
            {data && (
              <>
                {data.items.map((r) => (
                  <label key={r.id} class="rd-field">
                    {r.title} · {r.uom}
                    <input
                      class="input"
                      type="number"
                      min="0"
                      step="any"
                      required
                      value={quantities[r.id]}
                      disabled={busy}
                      onInput={(e) => setQty({ ...quantities, [r.id]: e.currentTarget.value })}
                    />
                  </label>
                ))}
                <small>
                  {t(
                    "Enter zero to leave a line out of this document.",
                    "أدخل صفراً لاستبعاد بند من هذا المستند.",
                  )}
                </small>
                {data.selling && (
                  <label class="rd-field">
                    {t("Ship to", "عنوان الشحن")}
                    <select
                      class="input"
                      value={address}
                      onChange={(e) => setAddress(e.currentTarget.value)}
                      disabled={busy}
                    >
                      <option value="">{t("No shipping address", "دون عنوان شحن")}</option>
                      {address && !data.addresses.some((a) => a.name === address) && (
                        <option value={address}>{address}</option>
                      )}
                      {data.addresses.map((a) => (
                        <option key={a.name} value={a.name}>
                          {a.title || a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label class="rd-field">
                  {t("Shipping charge", "رسوم الشحن")}
                  <select
                    class="input"
                    value={rule}
                    onChange={(e) => setRule(e.currentTarget.value)}
                    disabled={busy}
                  >
                    <option value="">{t("No shipping rule", "دون قاعدة شحن")}</option>
                    {rule && !data.rules.some((r) => r.name === rule) && <option value={rule}>{rule}</option>}
                    {data.rules.map((r) => (
                      <option key={r.name} value={r.name}>
                        {r.label || r.name}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {error && <Problem t={t} message={error} retry={load} />}
            {data && (
              <button class="button primary" disabled={busy}>
                {t("Save draft", "حفظ المسودة")}
              </button>
            )}
          </form>
        </ActivityDialog>
      )}
    </>
  );
}
