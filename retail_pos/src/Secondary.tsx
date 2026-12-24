import { TransactionHeading } from "./TransactionLayout";
import { useEffect, useState } from "preact/hooks";
import { Icon, type IconName } from "./Icon";
import { registerPath, shortInvoice } from "./routes";
import { rpc } from "./api";
import { AccountSettlement } from "./AccountSettlement";
import { ReceiptDialog, ReceiptPrintControls } from "./ReceiptDialog";
import { PaymentModeDialog } from "./PaymentModeDialog";
import { PaymentActivity } from "./SecondaryPayments";
import {
  ActivityDialog,
  Metric,
  Problem,
  useResource,
  type SecondaryProps,
  type Translate,
} from "./SecondaryShared";
import "./secondary.css";

interface Invoice {
  cart_reference?: string;
  name: string;
  order?: string;
  party: string;
  date: string;
  time: string;
  status: "paid" | "partial" | "unpaid" | "returned";
  total: number;
  outstanding?: number;
  methods: string[];
  products?: string[];
  currency: string;
  conversion_rate: number;
  source?: string;
  customer?: string;
  due_date?: string;
  return_name?: string;
  can_change_payment?: boolean;
  refunds?: { mode_of_payment: string; amount: number }[];
  customer_credit?: number;
  receivable_reduction?: number;
}

function Invoices({ store, currency, sessionName, lang, permissions, page, startReturn, returnInvoice, route }: SecondaryProps) {
  const t: Translate = (en, ar) => (lang === "ar" ? ar : en);
  const data = useResource(() => rpc<Invoice[]>("rms.api.retail_activity.invoices", { store }), [store]);
  const [settling, setSettling] = useState("");
  const status = route.section === "view" ? route.params.get("status") : route.section;
  const filter = status === "paid" || status === "partial" || status === "unpaid" || status === "returned" ? status : "all";
  const listPath = filter === "all" ? registerPath("invoices") : registerPath("invoices", filter);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const receiptName = route.section === "view" ? route.name : "";
  function openReceipt(row: Invoice) {
    const path = registerPath("invoices", "view", row.name);
    route.go(filter === "all" ? path : path + "?status=" + filter);
  }
  const closeReceipt = () => route.go(listPath, { up: true });
  useEffect(() => setOffset(0), [filter]);
  const [paying, setPaying] = useState("");
  const [notice, setNotice] = useState("");
  const list = data.value || [];
  const receipt = receiptName ? list.find(row => row.name === receiptName) : undefined;
  const labels = {
    all: t("All invoices", "كل الفواتير"),
    paid: t("Paid", "مدفوعة"),
    partial: t("Partially settled", "مسددة جزئيا"),
    unpaid: t("Unpaid", "غير مدفوعة"),
    returned: t("Returns", "المرتجعات"),
  };
  const rows = list.filter(
    (row) =>
      (filter === "all" ? page !== "returns" || row.status === "returned" : row.status === filter) &&
      [row.name, row.cart_reference, row.party, row.order, row.source, row.date, ...(row.products || [])].join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase())
  );
  const byStatus = (key: string) => list.filter((row) => row.status === key);
  const paid = byStatus("paid"),
    unpaid = list.filter((row) => Number(row.outstanding) > 0),
    returned = byStatus("returned");
  const total = paid.reduce((sum, row) => sum + row.total * row.conversion_rate, 0);
  const fmt = new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const pageNo = Math.min(offset, Math.max(0, Math.ceil(rows.length / 8) - 1));
  const canPrint = permissions?.can_reprint_receipts !== false;
  const metrics: [IconName, string, number, string][] = [
    [
      "receipt",
      t("Settled sales", "المبيعات المسددة"),
      total,
      currency + " · " + paid.length + " " + t("paid invoices", "فواتير مدفوعة"),
    ],
    [
      "clock",
      t("Outstanding", "المبالغ المستحقة"),
      unpaid.reduce((n, row) => n + Number(row.outstanding || 0) * row.conversion_rate, 0),
      currency + " · " + unpaid.length + " " + t("awaiting payment", "بانتظار السداد"),
    ],
    [
      "return",
      t("Returns", "المرتجعات"),
      returned.reduce((n, row) => n + Math.abs(row.total) * row.conversion_rate, 0),
      currency + " · " + returned.length + " " + t("returned invoices", "فواتير مرتجعة"),
    ],
    [
      "tag",
      t("Average sale", "متوسط الفاتورة"),
      paid.length ? total / paid.length : 0,
      t("Across paid invoices", "للفواتير المدفوعة"),
    ],
  ];
  return (
    <section class="secondary-view">
      <TransactionHeading title={t("Invoices", "الفواتير")} icon="receipt"
        context={[store, `${t("Recent invoices", "الفواتير الأخيرة")} ${list.length}`].join(" · ")}
        action={startReturn && !receiptName
          ? { label: t("Return without invoice", "إرجاع بدون فاتورة"), icon: "return", run: startReturn } : undefined} />
      <div class="secondary-metrics">
        {metrics.map(([icon, label, value, foot], i) => (
          <Metric
            key={icon}
            icon={icon}
            label={label}
            value={data.value ? fmt.format(value) : "—"}
            foot={foot}
            featured={i === 0}
          />
        ))}
      </div>
      {data.error && <Problem t={t} message={data.error} retry={data.reload} />}
      {notice && (
        <p class="secondary-form-message" role="status">
          {notice}
        </p>
      )}
      <div class="secondary-panel">
        <div class="secondary-table-toolbar">
          <div class="secondary-filter-tabs">
            {Object.entries(labels).map(([key, label]) => (
              <button
                key={key}
                class={filter === key ? "is-active" : ""}
                onClick={() => route.go(key === "all" ? registerPath("invoices") : registerPath("invoices", key))}
              >
                {label}
                <span>{key === "all" ? list.length : byStatus(key).length}</span>
              </button>
            ))}
          </div>
          <label class="secondary-search">
            <Icon name="search" size={18} />
            <input
              type="search"
              aria-label={t("Search invoices", "بحث الفواتير")}
              value={query}
              placeholder={t("Invoice, customer, item or date…", "الفاتورة أو العميل أو الصنف أو التاريخ…")}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setOffset(0);
              }}
            />
          </label>
        </div>
        <div class="secondary-table-scroll">
          <table class="secondary-table">
            <thead>
              <tr>
                {[
                  t("Invoice", "الفاتورة"),
                  t("Customer", "العميل"),
                  t("Date", "التاريخ"),
                  t("Payment", "الدفع"),
                  t("Status", "الحالة"),
                  t("Total", "الإجمالي"),
                  t("Actions", "الإجراءات"),
                ].map((v, i) => (
                  <th
                    key={v}
                    class={i === 5 ? "secondary-number" : i === 6 ? "secondary-actions-head" : ""}
                  >
                    {v}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(pageNo * 8, (pageNo + 1) * 8).map((row) => (
                <tr key={row.name}>
                  <td>
                    <button class="secondary-invoice-link" title={row.name} onClick={() => openReceipt(row)}>
                      <bdi>{shortInvoice(row.name)}</bdi>
                      <Icon name="receipt" size={14} />
                    </button>
                    {row.source && <small title={row.source}>{t("Return of", "مرتجع من")} <bdi>{shortInvoice(row.source)}</bdi></small>}
                  </td>
                  <td>
                    <div class="secondary-customer">
                      <span class="secondary-avatar">{row.party?.slice(0, 1)}</span>
                      {row.party}
                    </div>
                  </td>
                  <td>
                    {row.date}
                    <small>{row.time.slice(0, 5)}</small>
                  </td>
                  <td>
                    {row.can_change_payment ? (
                      <button type="button" class="secondary-payment-method is-editable"
                        title={t("Change mode of payment", "تغيير طريقة الدفع")} onClick={() => { setNotice(""); setPaying(row.name); }}>
                        <Icon name="wallet" size={16} />
                        {row.methods.join(" / ")}
                        <Icon name="chevronDown" size={14} />
                      </button>
                    ) : (
                      <span class="secondary-payment-method">
                        {row.methods.length > 0 && <Icon name="wallet" size={16} />}
                        {row.methods.join(" / ") || "—"}
                      </span>
                    )}
                  </td>
                  <td>
                    <span
                      class={
                        "secondary-badge secondary-badge-" +
                        (row.status === "returned" ? "refunded" : row.status)
                      }
                    >
                      {labels[row.status]}
                    </span>
                    {!!row.outstanding && (
                      <small>
                        {fmt.format(row.outstanding)} {row.currency} · {row.due_date}
                      </small>
                    )}
                  </td>
                  <td class="secondary-number">
                    <b>{fmt.format(row.total)}</b>
                    <small>{row.currency}</small>
                  </td>
                  <td>
                    <div class="secondary-row-actions">
                      {!!row.outstanding && row.customer && sessionName && (
                        <button
                          title={t("Settle invoices", "تسوية الفواتير")}
                          aria-label={t("Settle invoices", "تسوية الفواتير")}
                          onClick={() => setSettling(row.customer!)}
                        >
                          <Icon name="wallet" size={17} />
                        </button>
                      )}
                      <button
                        title={t("Print receipt", "طباعة الإيصال")}
                        aria-label={t("Print receipt", "طباعة الإيصال")}
                        disabled={!canPrint}
                        onClick={() => openReceipt(row)}
                      >
                        <Icon name="printer" size={17} />
                      </button>
                      <button
                        class="secondary-return-button"
                        title={t("Return invoice", "إرجاع الفاتورة")}
                        aria-label={t("Return invoice", "إرجاع الفاتورة")}
                        disabled={row.status === "returned" || !returnInvoice}
                        onClick={() => returnInvoice?.(row.name)}
                      >
                        <Icon name="return" size={17} />
                      </button>
                      <button class="secondary-open-button" onClick={() => openReceipt(row)}>
                        {t("Open", "فتح")}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && !data.error && (
          <div class="secondary-empty">
            <Icon name="search" size={32} />
            <h3>
              {data.value
                ? t("No matching invoices", "لا توجد فواتير مطابقة")
                : t("Loading invoices…", "جارٍ تحميل الفواتير…")}
            </h3>
            {(query || filter !== "all") && (
              <button
                class="secondary-button"
                onClick={() => {
                  setQuery("");
                  route.go(registerPath("invoices"));
                }}
              >
                {t("Clear filters", "مسح الفلاتر")}
              </button>
            )}
          </div>
        )}
        <div class="secondary-pagination">
          <span>
            {t("Showing", "عرض")} {rows.length ? pageNo * 8 + 1 : 0}–
            {Math.min(rows.length, (pageNo + 1) * 8)} {t("of", "من")} {rows.length}
          </span>
          <div>
            <button disabled={!pageNo} onClick={() => setOffset(pageNo - 1)}>
              {t("Previous", "السابق")}
            </button>
            <span>{pageNo + 1}</span>
            <button disabled={(pageNo + 1) * 8 >= rows.length} onClick={() => setOffset(pageNo + 1)}>
              {t("Next", "التالي")}
            </button>
          </div>
        </div>
      </div>
      {settling && (
        <ActivityDialog title={t("Settle invoices", "تسوية الفواتير")} close={() => setSettling("")}>
          <div class="modal-body">
            <AccountSettlement
              store={store}
              customer={settling}
              t={t}
              onPosted={(doc) => {
                setSettling("");
                setNotice(t("Settlement posted", "تم ترحيل التسوية") + " · " + doc);
                data.reload();
              }}
            />
          </div>
        </ActivityDialog>
      )}
      {receiptName && !receipt && (
        <ActivityDialog title={receiptName} close={closeReceipt}>
          {data.error ? <Problem t={t} message={data.error} retry={data.reload} /> : data.value
            ? <p class="modal-body">{t("This invoice is unavailable in the current store’s recent history.", "هذه الفاتورة غير متاحة في سجل هذا الفرع.")}</p>
            : <p class="modal-body" role="status">{t("Loading invoice…", "جارٍ تحميل الفاتورة…")}</p>}
        </ActivityDialog>
      )}
      {receipt &&
        (receipt.order ? (
          <ReceiptDialog
            key={receipt.name}
            invoice={receipt.name}
            order={receipt.order}
            t={t}
            onClose={closeReceipt}
            printable={canPrint}
          />
        ) : (
          <ActivityDialog title={receipt.name} close={closeReceipt}>
            <div class="modal-body activity-form">
              <strong>{receipt.party}</strong>
              <span>
                {receipt.date} · {receipt.time}
              </span>
              <span>{receipt.source}</span>
              <b>
                {fmt.format(receipt.total)} {receipt.currency}
              </b>
              {receipt.refunds?.map((p) => (
                <span key={p.mode_of_payment}>
                  {t("Refund", "رد المبلغ")} · {p.mode_of_payment} · {fmt.format(p.amount)}{" "}
                  {receipt.currency}
                </span>
              ))}
              {!!receipt.receivable_reduction && (
                <span>
                  {t("Balance reduced", "تخفيض المستحق")} · {fmt.format(receipt.receivable_reduction)}
                </span>
              )}
              {!!receipt.customer_credit && (
                <span>
                  {t("Customer credit", "رصيد دائن للعميل")} · {fmt.format(receipt.customer_credit)}
                </span>
              )}
            </div>
            <ReceiptPrintControls order={receipt.name} invoice={receipt.name} returnName={receipt.return_name}
              printable={canPrint} t={t}/>
          </ActivityDialog>
        ))}
      {paying && (
        <PaymentModeDialog
          key={paying}
          store={store}
          invoice={paying}
          t={t}
          close={() => setPaying("")}
          completed={() => {
            setPaying("");
            setNotice(t("Mode of payment changed", "تم تغيير طريقة الدفع") + " · " + shortInvoice(paying));
            data.reload();
          }}
        />
      )}
    </section>
  );
}

export default function Secondary(props: SecondaryProps) {
  const paymentPage = ["payments", "expenses", "reports"].includes(props.page);
  return paymentPage ? (
    <PaymentActivity key={props.store + props.sessionName} {...props} />
  ) : (
    <Invoices key={props.store} {...props} />
  );
}
