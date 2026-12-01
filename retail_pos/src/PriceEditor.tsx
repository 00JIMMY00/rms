import { useEffect, useState } from "preact/hooks";
import { rpc } from "./api";
import { OrderModal } from "./OrderDialogs";
import type { CartLine, OrderDraft } from "./orders";
import { translate, type Lang } from "./register";

type Master = {
  price_list: string;
  currency: string;
  rate: number;
  modified: string;
};
export function PriceEditor({
  cart,
  line,
  lang,
  close,
  done,
}: {
  cart: OrderDraft;
  line: CartLine;
  lang: Lang;
  close: () => void;
  done: (name: string) => void;
}) {
  const t = translate(lang);
  const [name, setName] = useState(line.invoice_title || line.title);
  const [master, setMaster] = useState<Master>();
  const [rate, setRate] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const args = { cart, line_key: line.key };
  useEffect(() => {
    let active = true;
    rpc<Master>("rms.api.retail_pricing.maintenance", args)
      .then((result) => {
        if (active) {
          setMaster(result);
          setRate(String(result.rate));
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [line.key]);
  const changed = !!master && Number(rate) !== master.rate;
  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      if (master && changed)
        await rpc("rms.api.retail_pricing.update_rate", {
          ...args,
          price_list: master.price_list,
          modified: master.modified,
          rate,
        });
      done(name.trim() === line.title ? "" : name.trim());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <OrderModal
      title={t("Item pricing", "تسعير الصنف")}
      onClose={close}
      busy={busy}
    >
      <form
        class="modal-body activity-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label>
          {t("Item name on this invoice", "اسم الصنف في هذه الفاتورة")}
          <input
            value={name}
            maxLength={140}
            required
            onInput={(e) => setName(e.currentTarget.value)}
          />
        </label>
        {master && (
          <label>
            {master.price_list} · {master.currency}
            <input
              type="number"
              min={0}
              step=".01"
              required
              value={rate}
              onInput={(e) => setRate(e.currentTarget.value)}
            />
          </label>
        )}
        {changed && (
          <p>
            {t(
              "This price applies to future sales using this list.",
              "سيطبق هذا السعر على المبيعات القادمة التي تستخدم هذه القائمة."
            )}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <button class="button primary" disabled={busy || !name.trim()}>
          {changed
            ? t("Update price list", "تحديث قائمة الأسعار")
            : t("Apply invoice name", "تطبيق اسم الفاتورة")}
        </button>
      </form>
    </OrderModal>
  );
}
