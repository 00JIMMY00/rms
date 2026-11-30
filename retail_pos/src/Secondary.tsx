import { useRef, useState } from "preact/hooks";
import { Icon, type IconName } from "./Icon";
import { rpc } from "./api";
import { ReturnDialog } from "./SecondaryReturn";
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
  name: string;
  order?: string;
  party: string;
  date: string;
  time: string;
  status: "paid" | "unpaid" | "returned";
  total: number;
  outstanding?: number;
  methods: string[];
  currency: string;
  source?: string;
}

function Receipt({
  row,
  t,
  close,
  printable,
}: {
  row: Invoice;
  t: Translate;
  close: () => void;
  printable: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const html = useResource(
    async () =>
      printable && row.order
        ? rpc<string>("get_pos_invoice_print_html", { order_name: row.order, invoice_name: row.name })
        : "",
    [row.name, printable]
  );
  return (
    <ActivityDialog title={row.name} close={close}>
      {html.error && <Problem t={t} message={html.error} retry={html.reload} />}
      {html.value === undefined && !html.error && (
        <div class="modal-body">{t("Loading receipt…", "جارٍ تحميل الإيصال…")}</div>
      )}
      {html.value ? (
        <iframe
          ref={frame}
          sandbox="allow-same-origin allow-modals"
          title={row.name}
          class="activity-receipt"
          srcDoc={html.value}
          onLoad={() => setReady(true)}
        />
      ) : (
        <div class="modal-body activity-form">
          <strong>{row.party}</strong>
          <span>
            {row.date} · {row.time}
          </span>
          <span>{row.methods.join(" / ") || row.source}</span>
          <b>
            {row.total} {row.currency}
          </b>
        </div>
      )}
      {html.value && (
        <div class="modal-actions">
          <button
            class="button primary"
            disabled={!ready}
            onClick={() => frame.current?.contentWindow?.print()}
          >
            <Icon name="printer" size={16} />
            {t("Print receipt", "طباعة الإيصال")}
          </button>
        </div>
      )}
    </ActivityDialog>
  );
}

function Invoices({ store, currency, sessionName, lang, permissions, page }: SecondaryProps) {
  const t: Translate = (en, ar) => (lang === "ar" ? ar : en);
  const data = useResource(() => rpc<Invoice[]>("rms.api.retail_activity.invoices", { store }), [store]);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [receipt, setReceipt] = useState<Invoice>();
  const [returnInvoice, setReturnInvoice] = useState("");
  const [notice, setNotice] = useState("");
  const list = data.value || [];
  const labels = {
    all: t("All invoices", "كل الفواتير"),
    paid: t("Paid", "مدفوعة"),
    unpaid: t("Unpaid", "غير مدفوعة"),
    returned: t("Returns", "المرتجعات"),
  };
  const rows = list.filter(
    (row) =>
      (filter === "all" ? page !== "returns" || row.status === "returned" : row.status === filter) &&
      (row.name + " " + row.party + " " + (row.source || ""))
        .toLowerCase()
        .includes(query.trim().toLowerCase())
  );
  const byStatus = (key: string) => list.filter((row) => row.status === key);
  const paid = byStatus("paid"),
    unpaid = byStatus("unpaid"),
    returned = byStatus("returned");
  const total = paid.reduce((sum, row) => sum + Number(row.total), 0);
  const fmt = new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const pageNo = Math.min(offset, Math.max(0, Math.ceil(rows.length / 8) - 1));
  const canPrint = permissions?.can_reprint_receipts !== false;
  const metrics: [IconName, string, number, string][] = [
    [
      "receipt",
      t("Collected sales", "المبيعات المحصلة"),
      total,
      currency + " · " + paid.length + " " + t("paid invoices", "فواتير مدفوعة"),
    ],
    [
      "clock",
      t("Outstanding", "المبالغ المستحقة"),
      unpaid.reduce((n, row) => n + Number(row.outstanding || 0), 0),
      currency + " · " + unpaid.length + " " + t("awaiting payment", "بانتظار السداد"),
    ],
    [
      "return",
      t("Returns", "المرتجعات"),
      returned.reduce((n, row) => n + Math.abs(row.total), 0),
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
      <div class="secondary-page-heading">
        <div>
          <h1>{t("Invoices", "الفواتير")}</h1>
          <p>{t("Search, print, and return invoices.", "بحث وطباعة وإرجاع الفواتير.")}</p>
        </div>
        <span class="secondary-subtle-label">
          <Icon name="receipt" size={17} />
          {t("Recent invoices", "الفواتير الأخيرة")} · {list.length}
        </span>
      </div>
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
                onClick={() => {
                  setFilter(key);
                  setOffset(0);
                }}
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
              placeholder={t("Invoice or customer…", "ابحث بالفاتورة أو العميل…")}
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
                    <button class="secondary-invoice-link" onClick={() => setReceipt(row)}>
                      {row.name}
                      <Icon name="receipt" size={14} />
                    </button>
                    <small>{row.source || row.order}</small>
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
                    <span class="secondary-payment-method">
                      {row.methods.length > 0 && <Icon name="wallet" size={16} />}
                      {row.methods.join(" / ") || "—"}
                    </span>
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
                  </td>
                  <td class="secondary-number">
                    <b>{fmt.format(row.total)}</b>
                    <small>{row.currency}</small>
                  </td>
                  <td>
                    <div class="secondary-row-actions">
                      <button
                        title={t("Print receipt", "طباعة الإيصال")}
                        aria-label={t("Print receipt", "طباعة الإيصال")}
                        disabled={!row.order || !canPrint}
                        onClick={() => setReceipt(row)}
                      >
                        <Icon name="printer" size={17} />
                      </button>
                      <button
                        title={t("Return invoice", "إرجاع الفاتورة")}
                        aria-label={t("Return invoice", "إرجاع الفاتورة")}
                        disabled={row.status !== "paid" || !sessionName}
                        onClick={() => {
                          setNotice("");
                          setReturnInvoice(row.name);
                        }}
                      >
                        <Icon name="return" size={17} />
                      </button>
                      <button class="secondary-open-button" onClick={() => setReceipt(row)}>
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
                  setFilter("all");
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
      {receipt && (
        <Receipt row={receipt} t={t} close={() => setReceipt(undefined)} printable={canPrint} />
      )}
      {returnInvoice && (
        <ReturnDialog
          key={returnInvoice}
          store={store}
          invoice={returnInvoice}
          t={t}
          close={() => setReturnInvoice("")}
          completed={(name) => {
            setReturnInvoice("");
            setNotice(t("Return approved", "تم اعتماد المرتجع") + " · " + name);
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
