import { useEffect, useState } from "preact/hooks";
import { rpc, transactionId } from "./api";
import { ActivityDialog, Problem, errorText, useResource, type Translate } from "./SecondaryShared";
import { FulfillmentEditor } from "./FulfillmentEditor";
import { Icon } from "./Icon";
import "./secondary.css";
import "./retail-documents.css";

const api = "rms.api.retail_documents.";
const names: Record<string, string> = {
  Quotation: "عرض سعر",
  "Sales Order": "أمر بيع",
  "Delivery Note": "إذن تسليم",
  "Sales Invoice": "فاتورة مبيعات",
  "Purchase Order": "أمر شراء",
  "Purchase Receipt": "إذن استلام",
  "Purchase Invoice": "فاتورة شراء",
  "Payment Entry": "سند دفع",
};
type Row = {
  zero_prices?: string[];
  name: string;
  party: string;
  status: string;
  docstatus: number;
  modified: string;
  amount: number;
  currency: string;
};
type Workspace = {
  can_submit: boolean;
  types: string[];
  kind: string;
  rows: Row[];
  create: string[];
  targets: string[];
  tenders: string[];
};
type Item = { item_code: string; qty: number };
const link = (kind: string, name: string) =>
  "/app/" + kind.toLowerCase().replaceAll(" ", "-") + "/" + encodeURIComponent(name);
function useDelayed(value: string) {
  const [term, set] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => set(value), 220);
    return () => clearTimeout(timer);
  }, [value]);
  return term;
}

export function Lookup({
  store,
  kind,
  value,
  change,
  label,
  purchase = false,
  required = false,
}: {
  store: string;
  kind: string;
  value: string;
  change(s: string): void;
  label: string;
  purchase?: boolean;
  required?: boolean;
}) {
  const [focused, focus] = useState(false);
  const term = useDelayed(value),
    id = "rms-doc-" + kind.replaceAll(" ", "-");
  const matches = useResource(
    () =>
      focused
        ? rpc<{ name: string; title: string }[]>(api + "lookup", {
            store,
            kind,
            term,
            purchase: purchase ? 1 : 0,
          })
        : Promise.resolve([]),
    [store, kind, term, purchase, focused],
  );
  return (
    <label class="rd-field">
      {label}
      <input
        class="input"
        aria-label={label}
        list={id}
        value={value}
        autoComplete="off"
        required={required}
        onFocus={() => focus(true)}
        onInput={(e) => change(e.currentTarget.value)}
      />
      <datalist id={id}>
        {matches.value?.map((r) => (
          <option key={r.name} value={r.name}>
            {r.title}
          </option>
        ))}
      </datalist>
      {matches.error && <small role="alert">{matches.error}</small>}
    </label>
  );
}

export default function RetailDocuments({
  store,
  brand,
  orderType,
  open,
  t,
}: {
  store: string;
  brand: string;
  orderType: string;
  open: boolean;
  t: Translate;
}) {
  const [kind, selectKind] = useState(""),
    [search, filter] = useState("");
  const term = useDelayed(search);
  const resource = useResource(
    () => rpc<Workspace>(api + "workspace", { store, kind, search: term }),
    [store, kind, term],
  );
  const data = resource.value,
    label = (dt: string) => t(dt, names[dt] || dt);
  const [create, newDoc] = useState(false),
    [conversion, convert] = useState<{ row: Row; target: string }>();
  const [party, setParty] = useState(""),
    [item, setItem] = useState(""),
    [qty, quantity] = useState("1");
  const [items, setItems] = useState<Item[]>([]),
    [date, setDate] = useState("");
  const [tender, method] = useState(""),
    [reference, refNo] = useState("");
  const [posting, post] = useState<Row>();
  const [acceptZero, allowZero] = useState(false);
  const [posted, confirmPosted] = useState("");
  const [busy, working] = useState(false),
    [error, fail] = useState("");
  const [result, showResult] = useState<{ kind: string; name: string }>();
  const dt = data?.kind || kind,
    buying = dt === "Purchase Order";
  const close = () => {
    newDoc(false);
    convert(undefined);
    post(undefined);
    fail("");
  };
  function start() {
    setParty("");
    setItems([]);
    setItem("");
    quantity("1");
    setDate(new Date().toLocaleDateString("en-CA"));
    fail("");
    newDoc(true);
  }
  async function submit() {
    if (busy) return;
    working(true);
    fail("");
    try {
      const target = conversion?.target || dt;
      const args = conversion
        ? { store, source_type: dt, source_name: conversion.row.name, target, tender, reference }
        : { store, kind: dt, party, date, items, ...(buying ? {} : { brand, order_type: orderType }) };
      const op = conversion ? "convert" : "create";
      const key = transactionId("document-" + op, args);
      const name = await rpc<string>(api + op, { ...args, request_id: key.id });
      key.completed();
      confirmPosted("");
      showResult({ kind: target, name });
      close();
      selectKind(target);
      filter("");
      resource.reload();
    } catch (e) {
      fail(errorText(e));
    } finally {
      working(false);
    }
  }
  async function submitDraft() {
    if (!posting || busy) return;
    working(true);
    fail("");
    try {
      const name = await rpc<string>(api + "submit", {
        store,
        kind: dt,
        name: posting.name,
        modified: posting.modified,
        accept_zero_prices: acceptZero ? 1 : 0,
      });
      close();
      showResult(undefined);
      confirmPosted(name);
      resource.reload();
    } catch (e) {
      fail(errorText(e));
    } finally {
      working(false);
    }
  }
  return (
    <section class="rd-view">
      <div class="rd-tools">
        <label class="rd-field">
          {t("Document type", "نوع المستند")}
          <select
            class="input"
            value={dt}
            onChange={(e) => {
              selectKind(e.currentTarget.value);
              filter("");
            }}
          >
            {(data?.types || (dt ? [dt] : [])).map((k) => (
              <option key={k} value={k}>
                {label(k)}
              </option>
            ))}
          </select>
        </label>
        <label class="rd-field rd-grow">
          {t("Search documents", "بحث المستندات")}
          <input
            class="input"
            type="search"
            value={search}
            placeholder={t("Document number or party", "رقم المستند أو الطرف")}
            onInput={(e) => filter(e.currentTarget.value)}
          />
        </label>
        <button class="button secondary" onClick={() => resource.reload()}>
          {t("Refresh", "تحديث")}
        </button>
        {open && data?.create.includes(dt) && (
          <button class="button primary" onClick={start}>
            <Icon name="plus" size={16} />
            {t("New draft", "مسودة جديدة")}
          </button>
        )}
      </div>
      {posted && (
        <p class="rd-result" role="status">
          {t("Submitted", "تم الاعتماد")} · {posted}
        </p>
      )}
      {result && (
        <p class="rd-result" role="status">
          {t("Draft ready for review", "المسودة جاهزة للمراجعة")} ·{" "}
          <a href={link(result.kind, result.name)} target="_blank" rel="noopener">
            {t("Open and edit", "فتح وتعديل")} {result.name} ↗
          </a>
        </p>
      )}
      {resource.error ? (
        <Problem t={t} message={resource.error} retry={resource.reload} />
      ) : !data ? (
        <p role="status">{t("Loading documents…", "جارٍ تحميل المستندات…")}</p>
      ) : !data.rows.length ? (
        <div class="rd-empty">
          <Icon name="list" size={28} />
          <p>
            {data.types.length
              ? t("No matching documents for this store.", "لا توجد مستندات مطابقة لهذا الفرع.")
              : t("You need ERP document read permissions.", "تحتاج إلى صلاحية قراءة مستندات النظام.")}
          </p>
        </div>
      ) : (
        <div class="rd-list">
          {data.rows.map((row) => (
            <article key={row.name}>
              <div>
                <a href={link(dt, row.name)} target="_blank" rel="noopener">
                  {row.name} ↗
                </a>
                <small>{row.party}</small>
              </div>
              <strong dir="ltr">
                {row.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{" "}
                {row.currency}
              </strong>
              <span class="rd-status">{row.status}</span>
              {open && row.docstatus === 0 && (
                <div class="rd-draft-actions">
                  {[
                    "Quotation",
                    "Sales Order",
                    "Delivery Note",
                    "Purchase Order",
                    "Purchase Receipt",
                  ].includes(dt) && (
                    <FulfillmentEditor
                      store={store}
                      kind={dt}
                      name={row.name}
                      t={t}
                      onSaved={resource.reload}
                    />
                  )}
                  {data.can_submit && (
                    <button
                      class="button secondary"
                      onClick={() => {
                        allowZero(false);
                        post(row);
                        fail("");
                      }}
                    >
                      {t("Submit draft", "اعتماد المسودة")}
                    </button>
                  )}
                </div>
              )}
              {open && row.docstatus === 1 && data.targets.length > 0 && (
                <label>
                  <select
                    class="input"
                    aria-label={t("Create linked draft", "إنشاء مسودة مرتبطة") + " " + row.name}
                    value=""
                    onChange={(e) => {
                      const target = e.currentTarget.value;
                      e.currentTarget.value = "";
                      if (!target) return;
                      convert({ row, target });
                      method(data.tenders[0] || "");
                      refNo("");
                      fail("");
                    }}
                  >
                    <option value="">{t("Create from…", "إنشاء من…")}</option>
                    {data.targets.map((k) => (
                      <option key={k} value={k}>
                        {label(k)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </article>
          ))}
        </div>
      )}
      {posting && (
        <ActivityDialog title={t("Submit document?", "اعتماد المستند؟")} close={close} busy={busy}>
          <div class="rd-form">
            <p>
              {label(dt)} · <b>{posting.name}</b>
            </p>
            <div>{posting.party}</div>
            <strong dir="ltr">
              {posting.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })} {posting.currency}
            </strong>
            {!!posting.zero_prices?.length && (
              <label class="rd-field">
                <span>
                  {t("Zero-priced items", "بنود بدون سعر")} · {posting.zero_prices.join(", ")}
                </span>
                <span>
                  <input
                    type="checkbox"
                    checked={acceptZero}
                    onChange={(e) => allowZero(e.currentTarget.checked)}
                  />{" "}
                  {t("I approve these items at zero price", "أوافق على اعتماد هذه البنود بسعر صفر")}
                </span>
              </label>
            )}
            {error && <Problem t={t} message={error} />}
            <button
              class="button primary"
              disabled={busy || (!!posting.zero_prices?.length && !acceptZero)}
              onClick={() => void submitDraft()}
            >
              {t("Confirm submission", "تأكيد الاعتماد")}
            </button>
          </div>
        </ActivityDialog>
      )}
      {(create || conversion) && (
        <ActivityDialog title={conversion ? label(conversion.target) : label(dt)} close={close} busy={busy}>
          <form
            class="rd-form"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {conversion ? (
              <p>
                {t("Source document", "المستند الأصلي")} · <b>{conversion.row.name}</b>
              </p>
            ) : (
              <>
                <Lookup
                  required
                  store={store}
                  kind={buying ? "Supplier" : "Customer"}
                  label={buying ? t("Supplier", "المورد") : t("Customer", "العميل")}
                  value={party}
                  change={setParty}
                />
                <label class="rd-field">
                  {dt === "Quotation" ? t("Valid until", "صالح حتى") : t("Delivery date", "تاريخ التسليم")}
                  <input
                    class="input"
                    type="date"
                    required
                    value={date}
                    onInput={(e) => setDate(e.currentTarget.value)}
                  />
                </label>
                <div class="rd-items">
                  <Lookup
                    store={store}
                    kind="Item"
                    purchase={buying}
                    label={t("Item", "الصنف")}
                    value={item}
                    change={setItem}
                  />
                  <label class="rd-field">
                    {t("Quantity", "الكمية")}
                    <input
                      class="input"
                      type="number"
                      min="0.000001"
                      step="any"
                      value={qty}
                      onInput={(e) => quantity(e.currentTarget.value)}
                    />
                  </label>
                  <button
                    type="button"
                    class="button secondary"
                    disabled={!item.trim() || !(Number(qty) > 0)}
                    onClick={() => {
                      setItems([...items, { item_code: item.trim(), qty: Number(qty) }]);
                      setItem("");
                      quantity("1");
                    }}
                  >
                    {t("Add", "إضافة")}
                  </button>
                </div>
                {items.map((r, i) => (
                  <div class="rd-line" key={i}>
                    <span>
                      {r.item_code} × {r.qty}
                    </span>
                    <button
                      type="button"
                      class="icon-button"
                      aria-label={t("Remove", "إزالة") + " " + r.item_code}
                      onClick={() => setItems(items.filter((_, n) => n !== i))}
                    >
                      <Icon name="trash" size={16} />
                    </button>
                  </div>
                ))}
              </>
            )}
            {conversion?.target === "Payment Entry" && (
              <>
                <label class="rd-field">
                  {t("Register payment method", "طريقة دفع نقطة البيع")}
                  <select
                    required
                    class="input"
                    value={tender}
                    onChange={(e) => method(e.currentTarget.value)}
                  >
                    {data?.tenders.map((s) => <option key={s}>{s}</option>)}
                  </select>
                </label>
                <label class="rd-field">
                  {t("Bank or payment reference", "مرجع البنك أو الدفع")}
                  <input
                    class="input"
                    maxLength={140}
                    value={reference}
                    onInput={(e) => refNo(e.currentTarget.value)}
                  />
                </label>
              </>
            )}
            <p>
              {t(
                "Open the draft in ERPNext to adjust quantities, shipping address and charges, then submit.",
                "افتح المسودة في ERPNext لتعديل الكميات وعنوان الشحن والرسوم ثم اعتمدها.",
              )}
            </p>
            {error && <Problem message={error} t={t} />}
            <button
              class="button primary"
              disabled={
                busy ||
                (!conversion && (!items.length || !!item.trim())) ||
                (conversion?.target === "Payment Entry" && !tender)
              }
            >
              {t("Prepare draft", "إعداد المسودة")}
            </button>
          </form>
        </ActivityDialog>
      )}
    </section>
  );
}
