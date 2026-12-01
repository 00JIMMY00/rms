import { useEffect, useRef, useState } from "preact/hooks";
import { AccountSettlement } from "./AccountSettlement";
import { rpc } from "./api";
import { OrderModal } from "./OrderDialogs";
import { errorText, Problem, useResource, type Translate } from "./SecondaryShared";
import { translate, type Lang } from "./register";

const api = "rms.api.retail_customers.";
type Customer = { name: string; customer_name: string; mobile_no?: string };
type Phone = { name?: string; contact?: string; phone: string; is_default: boolean };
type Address = {
  name?: string;
  address_line1: string;
  address_line2?: string;
  city: string;
  state?: string;
  country?: string;
  is_default: boolean;
};
type CustomerRecord = Customer & {
  phone_rows: Phone[];
  addresses: Address[];
  customer_group?: string;
  tax_id?: string;
  email: string;
  revision: string;
};
type Editor = { customer: CustomerRecord | null; groups: string[]; can_edit_master: boolean };
type Amounts = { currency: string; amount: number }[] | null;
type Account = {
  company: string;
  receivable: Amounts;
  credits: Amounts;
  advances: Amounts;
  loyalty_program?: string;
  points?: number;
  customer_price_list?: string;
};
type Change = { before: number; after: number };

function AccountOverview({
  store,
  customer,
  priceList,
  t,
  lang,
}: {
  store: string;
  customer: string;
  priceList?: string;
  t: Translate;
  lang: Lang;
}) {
  const { value, error, reload } = useResource(
    () => rpc<Account>(api + "account", { store, customer }),
    [store, customer]
  );
  const [settling, setSettling] = useState(false);
  const [posted, setPosted] = useState("");
  if (error) return <Problem t={t} message={error} retry={reload} />;
  if (!value) return <p role="status">{t("Loading account…", "جارٍ تحميل الحساب…")}</p>;
  const amounts = (balances: Amounts) =>
    balances === null
      ? t("Access restricted", "الصلاحية محدودة")
      : balances
          .map(
            (row) => row.amount.toLocaleString(lang, { maximumFractionDigits: 9 }) + " " + row.currency
          )
          .join(" · ") || t("None", "لا يوجد");
  const rows = [
    [t("Company", "الشركة"), value.company],
    [t("Outstanding sales invoices", "المستحق على فواتير المبيعات"), amounts(value.receivable)],
    [t("Sales invoice credit", "رصيد دائن من فواتير المبيعات"), amounts(value.credits)],
    [t("Unallocated receipts", "مقبوضات غير مخصصة"), amounts(value.advances)],
    [
      t("Loyalty points", "نقاط الولاء"),
      value.loyalty_program
        ? (value.points ?? 0).toLocaleString(lang) + " · " + value.loyalty_program
        : t("Not enrolled", "غير مشترك"),
    ],
    [t("Customer price list", "قائمة أسعار العميل"), value.customer_price_list || "—"],
    [t("POS profile price list", "قائمة أسعار نقطة البيع"), priceList || "—"],
  ];
  return (
    <>
      <p>
        {t(
          "Totals cover posted records you can view.",
          "تشمل الأرصدة المستندات المرحلة التي يمكنك الاطلاع عليها."
        )}
      </p>
      <dl class="customer-account">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd dir="auto">{value}</dd>
          </div>
        ))}
      </dl>
      {posted && <p role="status">{t("Settlement posted", "تم ترحيل التسوية")} · {posted}</p>}
      {settling ? <AccountSettlement {...{store, customer, t}} onPosted={doc => {
        setPosted(doc); setSettling(false); reload();
      }}/> : <button class="button secondary" onClick={() => setSettling(true)}>{t("Settle invoices", "تسوية الفواتير")}</button>}
    </>
  );
}

function Fields({
  editor,
  t,
  onSave,
  busy,
}: {
  editor: Editor;
  t: Translate;
  busy: boolean;
  onSave: (values: Record<string, unknown>) => void;
}) {
  const c = editor.customer;
  const [name, setName] = useState(c?.customer_name || "");
  const [email, setEmail] = useState(c?.email || "");
  const [tax, setTax] = useState(c?.tax_id || "");
  const [group, setGroup] = useState(c?.customer_group || "");
  const [phones, setPhones] = useState<Phone[]>(
    c?.phone_rows?.length ? c.phone_rows : [{ phone: "", is_default: true }]
  );
  const [addresses, setAddresses] = useState<Address[]>(c?.addresses || []);
  const field = (
    label: string,
    value: string,
    update: (s: string) => void,
    required = false,
    type = "text"
  ) => (
    <label>
      {label}
      <input
        class="input"
        type={type}
        value={value}
        required={required}
        maxLength={140}
        onInput={(e) => update(e.currentTarget.value)}
      />
    </label>
  );
  return (
    <form
      class="order-fields"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({
          customer_name: name.trim(),
          customer: c?.name,
          revision: c?.revision,
          phones,
          addresses,
          email: email.trim() !== (c?.email || "") ? email.trim() : undefined,
          customer_group: editor.can_edit_master && group && group !== c?.customer_group ? group : undefined,
          tax_id: editor.can_edit_master && tax.trim() !== (c?.tax_id || "") ? tax.trim() : undefined,
        });
      }}
    >
      <fieldset class="order-fields" disabled={busy}>
        <legend>{t("Customer details", "بيانات العميل")}</legend>
        {field(t("Customer name", "اسم العميل"), name, setName, true)}
        {field(t("Primary email", "البريد الإلكتروني الرئيسي"), email, setEmail, false, "email")}
        {editor.can_edit_master ? (
          <>
            <label>
              {t("Customer group", "مجموعة العملاء")}
              <select class="input" value={group} onChange={(e) => setGroup(e.currentTarget.value)}>
                {!c?.customer_group && (
                  <option value="">{t("Store default", "الإعداد الافتراضي للمتجر")}</option>
                )}
                {[...new Set([...(c?.customer_group ? [c.customer_group] : []), ...editor.groups])].map(
                  (g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  )
                )}
              </select>
            </label>
            {field(t("Tax ID", "الرقم الضريبي"), tax, setTax)}
          </>
        ) : (
          <>
            {c?.customer_group && (
              <p>
                {t("Customer group", "مجموعة العملاء")} · {c.customer_group}
              </p>
            )}
            {c?.tax_id && (
              <p>
                {t("Tax ID", "الرقم الضريبي")} · {c.tax_id}
              </p>
            )}
          </>
        )}
      </fieldset>
      <fieldset class="order-fields" disabled={busy}>
        <legend>{t("Phone numbers", "أرقام الهاتف")}</legend>
        {phones.map((row, i) => (
          <div class="order-fields customer-entry" key={row.name || i}>
            {field(
              t("Phone number", "رقم الهاتف") + " " + (i + 1),
              row.phone,
              (phone) => setPhones(phones.map((r, j) => (j === i ? { ...r, phone } : r))),
              true,
              "tel"
            )}
            <label class="order-choice">
              <input
                type="radio"
                name="primary-phone"
                checked={row.is_default}
                onChange={() => setPhones(phones.map((r, j) => ({ ...r, is_default: i === j })))}
              />
              {t("Default phone", "الهاتف الافتراضي")}
            </label>
            {!row.name && phones.length > 1 && (
              <button
                type="button"
                class="button secondary"
                onClick={() => {
                  const remaining = phones.filter((_, j) => j !== i);
                  setPhones(
                    row.is_default ? remaining.map((r, j) => ({ ...r, is_default: j === 0 })) : remaining
                  );
                }}
              >
                {t("Remove phone", "إزالة الهاتف")}
              </button>
            )}
          </div>
        ))}
        {phones.length < (c ? 50 : 10) && (
          <button
            type="button"
            class="button secondary"
            onClick={() => setPhones([...phones, { phone: "", is_default: false }])}
          >
            {t("Add phone", "إضافة هاتف")}
          </button>
        )}
      </fieldset>
      <fieldset class="order-fields" disabled={busy}>
        <legend>{t("Addresses", "العناوين")}</legend>
        {addresses.map((row, i) => {
          const update = (key: keyof Address, value: string) =>
            setAddresses(addresses.map((r, j) => (i === j ? { ...r, [key]: value } : r)));
          return (
            <div class="order-fields customer-entry" key={row.name || i}>
              {field(
                t("Street address", "عنوان الشارع"),
                row.address_line1,
                (v) => update("address_line1", v),
                true
              )}
              {field(t("Address line 2", "سطر العنوان الثاني"), row.address_line2 || "", (v) =>
                update("address_line2", v)
              )}
              {field(t("City", "المدينة"), row.city, (v) => update("city", v), true)}
              {field(t("State / governorate", "الولاية / المحافظة"), row.state || "", (v) =>
                update("state", v)
              )}
              {row.country && <small>{row.country}</small>}
              <label class="order-choice">
                <input
                  type="radio"
                  name="primary-address"
                  checked={row.is_default}
                  onChange={() => setAddresses(addresses.map((r, j) => ({ ...r, is_default: i === j })))}
                />
                {t("Default address", "العنوان الافتراضي")}
              </label>
              {!row.name && (
                <button
                  type="button"
                  class="button secondary"
                  onClick={() => {
                    const remaining = addresses.filter((_, j) => j !== i);
                    setAddresses(
                      row.is_default
                        ? remaining.map((r, j) => ({ ...r, is_default: j === 0 }))
                        : remaining
                    );
                  }}
                >
                  {t("Remove address", "إزالة العنوان")}
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          class="button secondary"
          onClick={() =>
            setAddresses([...addresses, { address_line1: "", city: "", is_default: !addresses.length }])
          }
        >
          {t("Add address", "إضافة عنوان")}
        </button>
      </fieldset>
      <button class="button primary" disabled={busy}>
        {t("Save and select", "حفظ واختيار")}
      </button>
    </form>
  );
}

function CustomerEditor({
  store,
  customer,
  t,
  lang,
  priceList,
  canViewHistory,
  busy,
  onSave,
}: {
  store: string;
  customer?: string;
  t: Translate;
  lang: Lang;
  priceList?: string;
  canViewHistory: boolean;
  busy: boolean;
  onSave: (values: Record<string, unknown>) => void;
}) {
  const editor = useResource(() => rpc<Editor>(api + "editor", { store, customer }), [store, customer]);
  const [showAccount, toggle] = useState(false);
  if (editor.error) return <Problem t={t} message={editor.error} retry={editor.reload} />;
  if (!editor.value) return <p role="status">{t("Loading details…", "جارٍ تحميل البيانات…")}</p>;
  return (
    <>
      {customer && canViewHistory && (
        <details onToggle={(e) => toggle(e.currentTarget.open)}>
          <summary>{t("Customer account", "حساب العميل")}</summary>
          {showAccount && <AccountOverview {...{ store, customer, priceList, t, lang }} />}
        </details>
      )}
      <Fields editor={editor.value} t={t} busy={busy} onSave={onSave} />
    </>
  );
}

export function CustomerDialog({
  lang,
  store,
  currentCustomer,
  defaultCustomer,
  canViewHistory,
  priceList,
  currency,
  compareTotal,
  onPick,
  onClose,
}: {
  lang: Lang;
  store: string;
  currentCustomer: string;
  defaultCustomer?: string;
  canViewHistory: boolean;
  priceList?: string;
  currency: string;
  compareTotal: (customer: string) => Promise<Change | void>;
  onPick: (c: Customer) => void;
  onClose: () => void;
}) {
  const t = translate(lang);
  const [query, search] = useState("");
  const [rows, setRows] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [version, refresh] = useState(0);
  const [searchError, setSearchError] = useState("");
  const [editing, edit] = useState<string | null>(null);
  const [candidate, choose] = useState<Customer>();
  const [change, setChange] = useState<Change>();
  const [error, setError] = useState("");
  const [busy, working] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    if (editing !== null || candidate) return;
    let active = true;
    setLoading(true);
    setSearchError("");
    const timer = setTimeout(async () => {
      try {
        const result = await rpc<Customer[]>("get_customers", { search: query, limit: 50 });
        if (active) setRows(result);
      } catch (e) {
        if (active) setSearchError(errorText(e));
      } finally {
        if (active) setLoading(false);
      }
    }, 140);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, store, editing, candidate, version]);

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    working(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      lock.current = false;
      working(false);
    }
  }
  async function select(c: Customer) {
    choose(c);
    edit(null);
    const result = await compareTotal(c.name);
    if (result) setChange(result);
    else onPick(c);
  }
  function back() {
    edit(null);
    choose(undefined);
    setChange(undefined);
    setError("");
  }
  const title = candidate
    ? candidate.customer_name
    : editing === ""
    ? t("New customer", "عميل جديد")
    : editing
    ? t("Customer details", "بيانات العميل")
    : t("Choose customer", "اختيار العميل");
  return (
    <OrderModal
      key={candidate ? "selection" : editing === null ? "search" : "edit:" + editing}
      title={title}
      onClose={onClose}
      busy={busy}
    >
      <div class="modal-body order-fields">
        {candidate ? (
          <>
            {busy && <p role="status">{t("Checking cart total…", "جارٍ مراجعة إجمالي السلة…")}</p>}
            {change && (
              <p role="status">
                {t("Cart total changed", "تغير إجمالي السلة")} · {change.before.toLocaleString(lang)}{" "}
                {currency} → {change.after.toLocaleString(lang)} {currency}
              </p>
            )}
            {!busy && (
              <button
                class="button primary"
                onClick={() => (change ? onPick(candidate) : void run(() => select(candidate)))}
              >
                {change
                  ? t("Accept total and select", "قبول الإجمالي واختيار العميل")
                  : t("Retry selection", "إعادة محاولة الاختيار")}
              </button>
            )}
          </>
        ) : editing !== null ? (
          <CustomerEditor
            key={editing}
            {...{ store, t, lang, priceList, canViewHistory, busy }}
            customer={editing || undefined}
            onSave={(values) =>
              void run(async () => {
                const saved = await rpc<Customer>(api + "save", { store, ...values });
                await select(saved);
              })
            }
          />
        ) : (
          <>
            <input
              class="input"
              data-autofocus
              placeholder={t("Name or phone number", "الاسم أو رقم الهاتف")}
              aria-label={t("Search customers", "بحث العملاء")}
              value={query}
              onInput={(e) => search(e.currentTarget.value)}
            />
            {loading ? (
              <p role="status">{t("Searching…", "جارٍ البحث…")}</p>
            ) : searchError ? (
              <Problem t={t} message={searchError} retry={() => refresh((n) => n + 1)} />
            ) : (
              <div class="retail-choices">
                {rows.map((c) => (
                  <div class="customer-choice" key={c.name}>
                    <button onClick={() => void run(() => select(c))}>
                      <strong>{c.customer_name}</strong>
                      <small>{c.mobile_no || c.name}</small>
                    </button>
                    <button
                      aria-label={t("Details for ", "بيانات ") + c.customer_name}
                      onClick={() => edit(c.name)}
                    >
                      {t("Details", "البيانات")}
                    </button>
                  </div>
                ))}
                {!rows.length && <p>{t("No matching customers", "لا يوجد عملاء مطابقون")}</p>}
              </div>
            )}
            {currentCustomer && (
              <button class="button secondary" onClick={() => edit(currentCustomer)}>
                {t("Current customer details", "بيانات العميل الحالي")} · {currentCustomer}
              </button>
            )}
            {defaultCustomer && defaultCustomer !== currentCustomer && (
              <button
                class="button secondary"
                onClick={() =>
                  void run(() => select({ name: defaultCustomer, customer_name: defaultCustomer }))
                }
              >
                {t("Use store default", "اختيار عميل المتجر الافتراضي")} · {defaultCustomer}
              </button>
            )}
            <button class="button secondary" onClick={() => edit("")}>
              {t("New customer", "عميل جديد")}
            </button>
          </>
        )}
        {error && (
          <p role="alert" class="order-error">
            {error}
          </p>
        )}
        {(candidate || editing !== null) && (
          <button class="button secondary" disabled={busy} onClick={back}>
            {t("Back to search", "العودة إلى البحث")}
          </button>
        )}
      </div>
    </OrderModal>
  );
}
