import { useState } from "preact/hooks";
import { rpc } from "./api";
import { useResource, type Translate } from "./SecondaryShared";
import { Lookup } from "./RetailDocuments";
import { OrderModal } from "./OrderDialogs";
import type { OrderDraft } from "./orders";

export type Details = {
  salesperson?: string;
  po_no?: string;
  po_date?: string;
  posting_date?: string;
  reference?: string;
  extra?: Record<string, string>;
};
export default function InvoiceDetails({
  draft,
  t,
  close,
  save,
}: {
  draft: OrderDraft;
  t: Translate;
  close(): void;
  save(note: string, details: Details): void;
}) {
  const [note, setNote] = useState(draft.order_notes || "");
  const [details, set] = useState<Details>(draft.invoice_details || {});
  const labels = useResource(
    () => rpc<string[]>("rms.api.retail_documents.metadata_options", { store: draft.store }),
    [draft.store]
  );
  function input(key: "posting_date" | "po_no" | "po_date" | "reference", label: string, type = "text") {
    return (
      <label class="rd-field">
        {label}
        <input
          class="input"
          type={type}
          maxLength={140}
          value={details[key] || ""}
          onInput={(e) => set({ ...details, [key]: e.currentTarget.value })}
        />
      </label>
    );
  }
  return (
    <OrderModal title={t("Invoice details", "تفاصيل الفاتورة")} onClose={close}>
      <form
        class="rd-form"
        onSubmit={(e) => {
          e.preventDefault();
          const extra = labels.value
            ? Object.fromEntries(
                Object.entries(details.extra || {}).filter(([k]) => labels.value?.includes(k))
              )
            : details.extra;
          save(note, { ...details, extra });
        }}
      >
        <label class="rd-field">
          {t("Note", "ملاحظة")}
          <textarea
            class="input"
            data-autofocus
            maxLength={2000}
            value={note}
            onInput={(e) => setNote(e.currentTarget.value)}
          />
        </label>
        {!draft.receiptlessReturn && (
          <details>
            <summary>{t("Transaction fields", "حقول المعاملة")}</summary>
            <div class="rd-form">
              <Lookup
                store={draft.store}
                kind="Sales Person"
                label={t("Salesperson", "مندوب المبيعات")}
                value={details.salesperson || ""}
                change={(salesperson) => set({ ...details, salesperson })}
              />
              {input("po_no", t("Customer PO number", "رقم طلب شراء العميل"))}
              {input("po_date", t("Customer PO date", "تاريخ طلب شراء العميل"), "date")}
              {input("posting_date", t("Posting date", "تاريخ الترحيل"), "date")}
              {input("reference", t("Authorization reference", "مرجع التفويض"))}
              {labels.value?.map((label) => (
                <label key={label} class="rd-field">
                  {label}
                  <input
                    class="input"
                    maxLength={250}
                    value={details.extra?.[label] || ""}
                    onInput={(e) =>
                      set({ ...details, extra: { ...details.extra, [label]: e.currentTarget.value } })
                    }
                  />
                </label>
              ))}
              {labels.error && <p role="alert">{labels.error}</p>}
            </div>
          </details>
        )}
        <button class="button primary">{t("Save details", "حفظ التفاصيل")}</button>
      </form>
    </OrderModal>
  );
}
