import { useEffect, useState } from "preact/hooks";
import { rpc } from "./api";
import { OrderModal } from "./OrderDialogs";
import { type OrderContext } from "./orders";
import { type Lang, translate } from "./register";

export function CreateRetailItem({
  context,
  lang,
  onClose,
  onCreated,
}: {
  context: OrderContext;
  lang: Lang;
  onClose(): void;
  onCreated(name: string): void;
}) {
  const t = translate(lang);
  const [options, setOptions] = useState<{
    categories: string[];
    uoms: string[];
  }>();
  const [title, setTitle] = useState(""),
    [category, setCategory] = useState(""),
    [uom, setUom] = useState("");
  const [rate, setRate] = useState(""),
    [cost, setCost] = useState(""),
    [stock, setStock] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const { store, brand } = context;
  useEffect(() => {
    let active = true;
    rpc<{ categories: string[]; uoms: string[] }>(
      "rms.api.retail_inventory.create_options",
      { store, brand }
    )
      .then((value) => {
        if (active) setOptions(value);
      })
      .catch((e) => {
        if (active) setError(String(e.message || e));
      });
    return () => {
      active = false;
    };
  }, [store, brand]);
  async function create() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      onCreated(
        await rpc<string>("rms.api.retail_inventory.create_item", {
          store,
          brand,
          title,
          category,
          uom,
          rate,
          maintain_stock: Number(stock),
          valuation_rate: stock ? cost : 0,
        })
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  return (
    <OrderModal
      title={t("Create item", "إنشاء صنف")}
      busy={busy}
      onClose={onClose}
    >
      <form
        class="modal-body order-fields"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <label>
          {t("Item name", "اسم الصنف")}
          <input
            class="input"
            required
            maxLength={140}
            value={title}
            onInput={(e) => setTitle(e.currentTarget.value)}
          />
        </label>
        <label>
          {t("Menu category", "فئة القائمة")}
          <select
            class="input"
            required
            value={category}
            onChange={(e) => setCategory(e.currentTarget.value)}
          >
            <option value="">{t("Select category", "اختَر فئة")}</option>
            {options?.categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          {t("Stock unit", "وحدة المخزون")}
          <select
            class="input"
            required
            value={uom}
            onChange={(e) => setUom(e.currentTarget.value)}
          >
            <option value="">{t("Select unit", "اختَر وحدة")}</option>
            {options?.uoms.map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        </label>
        <label>
          {t("Selling price", "سعر البيع")}
          <input
            class="input"
            required
            type="number"
            min="0"
            step=".01"
            value={rate}
            onInput={(e) => setRate(e.currentTarget.value)}
          />
        </label>
        <label class="order-choice">
          <input
            type="checkbox"
            checked={stock}
            onChange={(e) => setStock(e.currentTarget.checked)}
          />
          {t("Maintain stock", "تتبع المخزون")}
        </label>
        {stock && (
          <label>
            {t("Valuation rate (unit cost)", "سعر التقييم (تكلفة الوحدة)")}
            <input
              class="input"
              required
              type="number"
              min="0.01"
              step="any"
              value={cost}
              onInput={(e) => setCost(e.currentTarget.value)}
            />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <button class="button primary" disabled={busy || !options}>
          {t("Create item", "إنشاء صنف")}
        </button>
      </form>
    </OrderModal>
  );
}
