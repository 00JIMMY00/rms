import { usePurchaseColumns } from "./PurchaseCartColumns";
import { SupplierPicker, type Supplier } from "./SupplierPicker";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { purchasingList, registerPath, type RegisterRoute } from "./routes";
import { rpc, transactionId } from "./api";
import {
  ActivityDialog,
  Problem,
  errorText,
  useResource,
  type Translate,
} from "./SecondaryShared";
import { Icon } from "./Icon";
import "./secondary.css";
import "./retail-documents.css";
import { HistorySearch, RecordValue, TransactionFooter, TransactionHeading } from "./TransactionLayout";
import { PurchaseProductShelf } from "./PurchaseProductShelf";
import PurchasingOverview from "./PurchasingOverview";
import { useKeyboardScanner } from "./useKeyboardScanner";

const api = "rms.api.retail_documents.";
const request = "Material Request";
const invoice = "Purchase Invoice";
type Row = {
  outstanding_amount?: number;
  date?: string;
  bill_no?: string;
  schedule_date?: string;
  per_received?: number;
  name: string;
  party: string;
  status: string;
  docstatus: number;
  modified: string;
  amount: number;
  currency: string;
};
type Workspace = {
  has_more?: boolean;
  currency: string;
  tenders: string[];
  bank_tenders: string[];
  can_post_purchase?: boolean;
  types: string[];
  statuses: Record<string, string[]>;
  kind: string;
  rows: Row[];
  create: string[];
  targets: string[];
  can_submit: boolean;
  can_write?: boolean;
  can_create_supplier?: boolean;
};
type PurchaseDetails = {
  supplier: string;
  date: string;
  reference?: string;
  status: string;
  docstatus: number;
  currency: string;
  total: number;
  outstanding: number | null;
  items: { code: string; title: string; qty: number; uom: string; barcode?: string; rate: number; amount: number }[];
};
type Line = {
  barcode?: string;
  item_code: string;
  item_name: string;
  qty: string;
  rate: string;
  uom?: string;
  material_request_item?: string;
  maxQty?: number;
  amount?: number;
};
const blankFilters = { search: "", status: "", from: "", to: "", offset: 0 };
type RecordFilters = typeof blankFilters;
const link = (kind: string, name: string) =>
  "/app/" +
  kind.toLowerCase().replaceAll(" ", "-") +
  "/" +
  encodeURIComponent(name);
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
}: {
  store: string;
  kind: string;
  value: string;
  change(s: string): void;
  label: string;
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
          })
        : Promise.resolve([]),
    [store, kind, term, focused],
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
        onFocus={() => {
          if (focused) matches.reload();
          else focus(true);
        }}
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
  open,
  t,
  route,
}: {
  store: string;
  open: boolean;
  t: Translate;
  route: RegisterRoute;
}) {
  const overview = route.section === "overview";
  const initial = useResource(
    () => rpc<Workspace>(api + "workspace", { store, include_rows: 0 }),
    [store],
  );
  const access = initial.value;
  const panel = route.section === "invoices" ? invoice : route.section === "material-requests" ? request : "";
  const viewing = panel === invoice ? route.name : "";
  const requestedKind = route.section === "new-material-request" ? request
    : route.section === "new-invoice" || route.section === "from-request" ? invoice : "";
  const requestedSource = route.section === "from-request" ? route.name : "";
  const [lastEditor, rememberEditor] = useState<{ kind: string; source: string }>();
  const [recordFilters, setRecordFilters] = useState<Record<string, RecordFilters>>({});
  const [revision, revise] = useState(0);
  const [notice, notify] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => notify(""), 6000);
    return () => clearTimeout(timeout);
  }, [notice]);
  useLayoutEffect(() => {
    if (panel || overview) return;
    rememberEditor({ kind: requestedKind, source: requestedSource });
  }, [panel, overview, requestedKind, requestedSource]);
  const beforeReplace = useRef<(() => boolean) | null>(null);
  const initialKind = access?.create.includes(invoice)
    ? invoice
    : access?.create.includes(request)
      ? request
      : "";
  const editor = panel || overview ? lastEditor : { kind: requestedKind, source: requestedSource };
  const current = editor ? editor.kind || initialKind : "";
  const editorPath = (kind: string, source?: string) =>
    source ? registerPath("documents", "from-request", source)
      : kind === invoice ? registerPath("documents", "new-invoice")
      : kind === request ? registerPath("documents", "new-material-request") : registerPath("documents");
  function replace(kind: string, source?: string) {
    revise(value => value + 1);
    route.go(editorPath(kind, source));
  }
  const listPath = (kind: string) => registerPath("documents", kind === invoice ? "invoices" : "material-requests");
  if (initial.error)
    return <Problem t={t} message={initial.error} retry={initial.reload} />;
  if (!access)
    return (
      <p role="status">{t("Loading purchasing…", "جارٍ تحميل المشتريات…")}</p>
    );
  if ((panel && !access.types.includes(panel)) || (!panel && requestedKind && !access.create.includes(requestedKind))) {
    return <div class="rh-readonly">
      <Problem t={t} message={t("You don’t have access to this purchasing screen.", "ليس لديك صلاحية لهذه الشاشة.")} />
      <button type="button" class="button secondary" onClick={() => route.go(registerPath("documents"), { up: true })}>
        {t("Back to purchasing", "العودة إلى المشتريات")}
      </button>
    </div>;
  }
  return (
    <>
      {editor && <div class="pr-entry" hidden={!!panel || overview}>
        {open && access.create.includes(current) ? (
          <PurchaseEditor
            key={current + ":" + editor.source + ":" + revision}
            store={store}
            kind={current}
            source={editor.source || undefined}
            workspace={access}
            t={t}
            beforeReplace={beforeReplace}
            historyOpen={!!panel || overview}
            openList={() => route.go(listPath(editor.source ? request : current))}
            listLabel={editor.source || current === request
              ? t("Material requests", "طلبات المواد") : t("Purchase invoices", "فواتير الشراء")}
            close={(kind) => replace(kind || initialKind)}
            saved={(name, posted) => {
              notify(
                (current === request
                  ? t("Submitted", "تم الاعتماد")
                  : posted
                    ? t("Posted", "تم الترحيل")
                    : t("Draft saved", "تم حفظ المسودة")) +
                  " · " +
                  name,
              );
              if (route.section && location.pathname === editorPath(editor.kind, editor.source)) {
                rememberEditor(undefined);
                route.go(registerPath("documents", purchasingList(route.section)), { up: true });
              } else {
                revise(value => value + 1);
              }
            }}
          />
        ) : (
          <div class="rh-readonly">
            <p>
              {!open
                ? t(
                    "Open a shift to enter a purchase.",
                    "افتح وردية لإدخال عملية شراء.",
                  )
                : t(
                    "You have view-only access to purchasing.",
                    "لديك صلاحية عرض المشتريات فقط.",
                  )}
            </p>
            {access.types.map((kind) => (
              <button key={kind} class="button secondary" onClick={() => route.go(listPath(kind))}>
                {kind === invoice
                  ? t("Invoices", "الفواتير")
                  : t("Material requests", "طلبات المواد")}
              </button>
            ))}
          </div>
        )}
      </div>}
      {notice && (
        <div role="status" class="rd-result rh-notice">
          {notice}
          <button
            type="button"
            aria-label={t("Dismiss", "إغلاق")}
            onClick={() => notify("")}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
      {overview && <PurchasingOverview store={store} t={t} route={route} revision={revision} />}
      {panel && (
        <PurchasingRecords
          key={panel}
          store={store}
          kind={panel}
          open={open}
          t={t}
          access={access}
          revision={revision}
          filters={recordFilters[panel] || blankFilters}
          setFilters={(value) => setRecordFilters(previous => ({ ...previous, [panel]: value }))}
          resume={open && current && editor && access.create.includes(current)
            ? () => route.go(editorPath(editor.kind, editor.source), { up: true }) : undefined}
          viewing={viewing}
          showInvoice={(name) => route.go(
            name ? registerPath("documents", "invoices", name) : registerPath("documents", "invoices"),
            name ? undefined : { up: true },
          )}
          start={(kind, source) => {
            if (!beforeReplace.current || beforeReplace.current()) {
              notify("");
              replace(kind, source);
            }
          }}
          notify={notify}
        />
      )}
    </>
  );
}

type HistoryColumn =
  | "name"
  | "party"
  | "amount"
  | "outstanding_amount"
  | "status"
  | "date"
  | "bill_no"
  | "schedule_date"
  | "per_received";

const historyPageSize = 60;

const statusArabic: Record<string, string> = {
  Draft: "مسودة",
  Submitted: "معتمد",
  Cancelled: "ملغى",
  Paid: "مدفوع",
  "Partly Paid": "مدفوع جزئيًا",
  Unpaid: "غير مدفوع",
  Overdue: "متأخر السداد",
  Return: "مرتجع",
  "Debit Note Issued": "صدر إشعار مدين",
  "Internal Transfer": "تحويل داخلي",
  Pending: "قيد الانتظار",
  Stopped: "متوقف",
  Ordered: "تم الطلب",
  "Partially Ordered": "تم الطلب جزئيًا",
  Received: "تم الاستلام",
  "Partially Received": "تم الاستلام جزئيًا",
  Issued: "تم الصرف",
  Transferred: "تم التحويل",
};

function PurchasingRecords({
  store,
  kind,
  open,
  t,
  access,
  revision,
  filters,
  setFilters,
  resume,
  start,
  notify,
  viewing,
  showInvoice,
}: {
  store: string;
  kind: string;
  open: boolean;
  t: Translate;
  access: Workspace;
  revision: number;
  filters: RecordFilters;
  setFilters(filters: RecordFilters): void;
  resume?: () => void;
  start(kind: string, source?: string): void;
  notify(text: string): void;
  viewing: string;
  showInvoice(name: string): void;
}) {
  const buying = kind === invoice;
  const { offset } = filters;
  const term = useDelayed(filters.search.trim());
  const invalidRange = !!(filters.from && filters.to && filters.from > filters.to);
  const pendingSearch = term !== filters.search.trim();
  const filtered = !!(filters.search.trim() || filters.status || filters.from || filters.to);
  const labelStatus = (status: string) => t(status, statusArabic[status] || status);
  function changeFilters(change: Partial<RecordFilters>) {
    setFilters({ ...filters, offset: 0, ...change });
  }
  const history = useResource(
    () => invalidRange || pendingSearch
      ? Promise.resolve(undefined)
      : rpc<Workspace>(api + "workspace", {
        store,
        kind,
        search: term,
        start: offset,
        status: filters.status,
        from_date: filters.from,
        to_date: filters.to,
      }),
    [store, kind, term, offset, filters.status, filters.from, filters.to, invalidRange, pendingSearch, revision],
  );
  const data = pendingSearch || invalidRange ? undefined : history.value;
  const all: HistoryColumn[] = buying
    ? [
        "name",
        "party",
        "status",
        "date",
        "amount",
        "outstanding_amount",
        "bill_no",
      ]
    : [
        "name",
        "status",
        "date",
        "schedule_date",
        "party",
        "amount",
        "per_received",
      ];
  const labels: Record<HistoryColumn, string> = {
    name: buying
      ? t("Purchase invoice", "فاتورة الشراء")
      : t("Material request", "طلب المواد"),
    party: buying ? t("Supplier", "المورد") : t("Requested by", "مقدم الطلب"),
    amount: buying ? t("Amount", "المبلغ") : t("Quantity", "الكمية"),
    outstanding_amount: t("Outstanding", "المتبقي"),
    status: t("Status", "الحالة"),
    date: buying ? t("Invoice date", "تاريخ الفاتورة") : t("Request date", "تاريخ الطلب"),
    bill_no: t("Supplier invoice no.", "رقم فاتورة المورد"),
    schedule_date: t("Required by", "مطلوب بحلول"),
    per_received: t("Received", "المستلم"),
  };
  const storageKey =
    "rms-retail:" +
    document.getElementById("app")?.dataset.user +
    ":history-columns:" +
    kind;
  const [columns, setColumns] = useState<HistoryColumn[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (Array.isArray(saved)) {
        const valid = all.filter((c) => saved.includes(c));
        if (valid.length) return all.filter((c) => c === "name" || valid.includes(c));
      }
    } catch {}
    return all.slice(0, 6);
  });
  function toggle(col: HistoryColumn) {
    const next = all.filter((c) =>
      c === col ? !columns.includes(c) : columns.includes(c),
    );
    setColumns(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {}
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const invoiceTrigger = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    if (!viewing) (invoiceTrigger.current?.isConnected ? invoiceTrigger.current : heading.current)?.focus();
  }, [viewing]);
  const [posting, post] = useState<Row>(),
    [draftPayments, setDraftPayments] = useState<Payment[]>([]);
  const [busy, working] = useState(false),
    [error, fail] = useState("");
  const paid = draftPayments.reduce((sum, r) => sum + Number(r.amount), 0);
  function review(row: Row) {
    fail("");
    setDraftPayments(
      buying && data?.tenders.length
        ? [{ mode_of_payment: data.tenders[0], amount: "", reference: "" }]
        : [],
    );
    post(row);
  }
  async function submit() {
    if (!posting || busy) return;
    working(true);
    fail("");
    try {
      const body = {
        store,
        kind,
        name: posting.name,
        modified: posting.modified,
        ...(buying
          ? {
              payments: draftPayments
                .filter((p) => Number(p.amount) > 0)
                .map((p) => ({ ...p, amount: Number(p.amount) })),
              expected_total: posting.amount,
            }
          : {}),
      };
      const key = transactionId("submit-document", body);
      await rpc(api + "submit", { ...body, request_id: key.id });
      key.completed();
      notify(t("Submitted", "تم الاعتماد") + " · " + posting.name);
      post(undefined);
      history.reload();
    } catch (e) {
      fail(errorText(e));
    } finally {
      working(false);
    }
  }
  function cell(col: HistoryColumn, row: Row) {
    if (col === "name")
      return buying ? (
        <a class="rh-record rh-invoice-link" href={registerPath("documents", "invoices", row.name)} onClick={(event) => {
          if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          invoiceTrigger.current = event.currentTarget;
          showInvoice(row.name);
        }}>
          <bdi>{row.name}</bdi><Icon name="chevronRight" size={15} />
        </a>
      ) : (
        <a class="rh-record" href={link(kind, row.name)} target="_blank" rel="noopener">
          <bdi>{row.name}</bdi> ↗
        </a>
      );
    if (col === "status")
      return (
        <span class={"rd-status status-" + row.docstatus}>{labelStatus(row.status)}</span>
      );
    if (col === "amount")
      return buying
        ? money(row.amount) + " " + row.currency
        : row.amount.toLocaleString();
    if (col === "outstanding_amount")
      return row.docstatus === 1
        ? money(Number(row.outstanding_amount || 0)) + " " + row.currency
        : "—";
    if (col === "per_received")
      return (
        Number(row.per_received || 0).toLocaleString(undefined, {
          maximumFractionDigits: 1,
        }) + "%"
      );
    return row[col] || "—";
  }
  const title = buying
    ? t("Purchase invoices", "فواتير الشراء")
    : t("Material requests", "طلبات المواد");
  const addLabel = buying ? t("Add Purchase Invoice", "إضافة فاتورة شراء") : t("Add Material Request", "إضافة طلب مواد");
  function canConvert(row: Row) {
    return open && !buying && row.docstatus === 1 && Number(row.per_received || 0) < 100
      && !["Stopped", "Cancelled", "Closed", "On Hold", "Received"].includes(row.status)
      && data?.targets.includes(invoice);
  }
  const showActions = data?.rows.some(row =>
    (row.docstatus === 0 && ((buying && data.can_write) || (open && data.can_submit))) || canConvert(row),
  );
  const list = (
    <section class="rh-history" aria-label={title}>
      <div class="rh-tools">
        <HistorySearch label={t("Search", "بحث")} value={filters.search}
          placeholder={buying ? t("Invoice, supplier, or reference", "الفاتورة أو المورد أو المرجع") : t("Request or requester", "الطلب أو مقدم الطلب")}
          change={search => changeFilters({ search })} />
        <label class="rh-filter">
          {labels.status}
          <select aria-label={labels.status} value={filters.status} onChange={(e) => changeFilters({ status: e.currentTarget.value })}>
            <option value="">{t("All statuses", "جميع الحالات")}</option>
            {access.statuses[kind]?.map(status => (
              <option key={status} value={status}>{labelStatus(status)}</option>
            ))}
          </select>
        </label>
        <label class="rh-filter">
          {t("From date", "من تاريخ")}
          <input type="date" value={filters.from} onInput={(e) => changeFilters({ from: e.currentTarget.value })} />
        </label>
        <label class="rh-filter">
          {t("To date", "إلى تاريخ")}
          <input type="date" value={filters.to} aria-invalid={invalidRange || undefined}
            aria-describedby={invalidRange ? "purchasing-date-error" : undefined}
            onInput={(e) => changeFilters({ to: e.currentTarget.value })} />
        </label>
        <details class="rh-columns">
          <summary>
            <Icon name="columns" size={16} />
            {t("Columns", "الأعمدة")}
          </summary>
          <div>
            {all.map((c) => (
              <label key={c}>
                <input
                  type="checkbox"
                  checked={columns.includes(c)}
                  disabled={c === "name"}
                  onChange={() => toggle(c)}
                />
                {labels[c]}
              </label>
            ))}
          </div>
        </details>
        {filtered && (
          <button type="button" class="rh-clear" onClick={() => setFilters(blankFilters)}>
            {t("Clear filters", "مسح عوامل التصفية")}
          </button>
        )}
      </div>
      {invalidRange ? (
        <p class="rh-filter-error" id="purchasing-date-error" role="alert">
          {t("The end date must be on or after the start date.", "يجب أن يكون تاريخ الانتهاء في تاريخ البدء أو بعده.")}
        </p>
      ) : history.error && !pendingSearch ? (
        <Problem t={t} message={history.error} retry={history.reload} />
      ) : !data ? (
        <p class="rh-empty" role="status">
          {t("Loading…", "جارٍ التحميل…")}
        </p>
      ) : !data.rows.length ? (
        <p class="rh-empty" role="status">
          {filtered ? t("No records match these filters.", "لا توجد سجلات تطابق عوامل التصفية.")
            : buying ? t("No purchase invoices yet.", "لا توجد فواتير شراء بعد.")
            : t("No material requests yet.", "لا توجد طلبات مواد بعد.")}
        </p>
      ) : (
        <div class="rh-scroll" role="region" aria-label={title} tabIndex={0}>
          <table>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c} data-column={c} scope="col">{labels[c]}</th>
                ))}
                {showActions && <th scope="col">{t("Actions", "إجراءات")}</th>}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.name} class={buying ? "rh-invoice-row" : undefined}>
                  {columns.map((c) => (
                    <td key={c} data-column={c}>{cell(c, row)}</td>
                  ))}
                  {showActions && (
                    <td>
                      <div class="rh-actions">
                        {buying && row.docstatus === 0 && data.can_write && (
                          <a class="button secondary" href={link(invoice, row.name)} target="_blank" rel="noopener">
                            <Icon name="edit" size={15} />{t("Edit draft in ERPNext", "تعديل المسودة في ERPNext")}
                          </a>
                        )}
                        {open && row.docstatus === 0 && data.can_submit && (
                          <button type="button" class="button secondary" onClick={() => review(row)}>
                            {t("Submit draft", "اعتماد المسودة")}
                          </button>
                        )}
                        {canConvert(row) && (
                          <button type="button" class="button secondary" onClick={() => start(invoice, row.name)}>
                            {t("Create invoice", "إنشاء فاتورة")}
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && (data.rows.length > 0 || offset > 0) && (
        <footer>
          <span role="status">
            {data.rows.length ? <bdi>{offset + 1}–{offset + data.rows.length}</bdi> : 0} {t("records", "سجل")}
          </span>
          {(offset > 0 || data.has_more) && <div class="rh-actions">
            <button class="button secondary" disabled={offset === 0}
              onClick={() => changeFilters({ offset: Math.max(0, offset - historyPageSize) })}>
              {t("Previous", "السابق")}
            </button>
            <button class="button secondary" disabled={!data.has_more} onClick={() => changeFilters({ offset: offset + historyPageSize })}>
              {t("Next", "التالي")}
            </button>
          </div>}
        </footer>
      )}
    </section>
  );
  const confirmation = posting && data && (
    <ActivityDialog
      title={t("Submit draft?", "اعتماد المسودة؟")}
      busy={busy}
      close={() => post(undefined)}
    >
      <div class="rd-form">
        <strong>{posting.name}</strong>
        <span>
          {posting.party} · {posting.amount}{" "}
          {buying ? posting.currency : t("units", "وحدة")}
        </span>
        {buying && (
          <>
            <PaymentFields
              workspace={data}
              payments={draftPayments}
              set={setDraftPayments}
              t={t}
            />
            <strong>
              {t("Remaining payable", "المتبقي للمورد")} ·{" "}
              {money(posting.amount - paid)} {posting.currency}
            </strong>
          </>
        )}
        {error && <Problem t={t} message={error} />}
        <button
          class="button primary"
          disabled={
            busy ||
            paid > posting.amount ||
            draftPayments.some(
              (r) =>
                Number(r.amount) < 0 ||
                (Number(r.amount) > 0 &&
                  data.bank_tenders.includes(r.mode_of_payment) &&
                  !r.reference.trim()),
            )
          }
          onClick={() => void submit()}
        >
          {t("Confirm submission", "تأكيد الاعتماد")}
        </button>
      </div>
    </ActivityDialog>
  );
  return (
    <>
      <section class="pi-screen pi-history" aria-labelledby="purchase-history-title" hidden={!!viewing}>
        <div class="pi-inner">
          <TransactionHeading title={title} context={store} icon={buying ? "receipt" : "list"} id="purchase-history-title" heading={heading}>
            {open && (access.create.includes(kind) || resume) && (
              <>
                {resume && <button type="button" class="button secondary" onClick={resume}>
                  {t("Resume entry", "متابعة الإدخال")}
                </button>}
                {access.create.includes(kind) && <button type="button" class="button primary" onClick={() => start(kind)}>
                  <Icon name="plus" size={16} />{addLabel}
                </button>}
              </>
            )}
          </TransactionHeading>
          {list}
        </div>
      </section>
      {viewing && (
        <PurchaseEditor
          key={viewing}
          store={store}
          kind={invoice}
          workspace={access}
          readOnlyInvoice={viewing}
          close={() => showInvoice("")}
          t={t}
        />
      )}
      {confirmation}
    </>
  );
}

type ItemOption = {
  name: string;
  title: string;
  uom?: string;
  rate?: number;
  barcode?: string;
  image?: string;
};
type Payment = { mode_of_payment: string; amount: string; reference: string };
const money = (value: number) =>
  value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

function PaymentFields({
  workspace,
  payments,
  set,
  t,
}: {
  workspace: Workspace;
  payments: Payment[];
  set(rows: Payment[]): void;
  t: Translate;
}) {
  const methods = workspace.tenders || [];
  function update(i: number, change: Partial<Payment>) {
    set(payments.map((row, n) => (n === i ? { ...row, ...change } : row)));
  }
  const next = methods.find(
    (name) => !payments.some((row) => row.mode_of_payment === name),
  );
  return (
    <div class="pw-payments">
      {payments.map((row, i) => (
        <div key={i} class="pw-payment">
          <label class="rd-field">
            {t("Payment method", "طريقة الدفع")}
            <select
              class="input"
              aria-label={t("Payment method", "طريقة الدفع")}
              value={row.mode_of_payment}
              onChange={(e) =>
                update(i, {
                  mode_of_payment: e.currentTarget.value,
                  reference: "",
                })
              }
            >
              {methods
                .filter(
                  (name) =>
                    name === row.mode_of_payment ||
                    !payments.some((r) => r.mode_of_payment === name),
                )
                .map((name) => (
                  <option key={name}>{name}</option>
                ))}
            </select>
          </label>
          <label class="rd-field">
            {t("Amount paid", "المبلغ المدفوع")}
            <input
              class="input"
              type="number"
              min="0"
              step="0.01"
              placeholder="0.00"
              value={row.amount}
              onInput={(e) => update(i, { amount: e.currentTarget.value })}
            />
          </label>
          {payments.length > 1 && (
            <button
              type="button"
              class="pw-remove"
              aria-label={t("Remove payment method", "إزالة طريقة الدفع")}
              onClick={() => set(payments.filter((_, n) => n !== i))}
            >
              <Icon name="trash" size={15} />
            </button>
          )}
          {Number(row.amount) > 0 &&
            workspace.bank_tenders?.includes(row.mode_of_payment) && (
              <label class="rd-field pw-reference">
                {t("Payment reference", "مرجع الدفع")}
                <input
                  required
                  class="input"
                  value={row.reference}
                  onInput={(e) =>
                    update(i, { reference: e.currentTarget.value })
                  }
                />
              </label>
            )}
        </div>
      ))}
      {next && (
        <button
          class="pw-add"
          type="button"
          onClick={() =>
            set([
              ...payments,
              { mode_of_payment: next, amount: "", reference: "" },
            ])
          }
        >
          <Icon name="plus" size={14} />
          {t("Add payment method", "إضافة طريقة دفع")}
        </button>
      )}
    </div>
  );
}

function PurchaseEditor({
  store,
  kind,
  source,
  workspace,
  t,
  close,
  saved,
  openList,
  listLabel,
  historyOpen,
  beforeReplace,
  readOnlyInvoice,
}: {
  store: string;
  kind: string;
  source?: string;
  workspace: Workspace;
  t: Translate;
  openList?(): void;
  listLabel?: string;
  historyOpen?: boolean;
  beforeReplace?: { current: (() => boolean) | null };
  close(target?: string): void;
  saved?(name: string, posted: boolean): void;
  readOnlyInvoice?: string;
}) {
  const buying = kind === invoice;
  const readOnly = !!readOnlyInvoice;
  const cartColumns = usePurchaseColumns(buying, t, readOnly);
  const backButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => backButton.current?.focus(), []);
  const detail = useResource(
    () => readOnlyInvoice
      ? rpc<PurchaseDetails>(api + "purchase_invoice_details", { store, name: readOnlyInvoice })
      : Promise.resolve(undefined),
    [store, readOnlyInvoice],
  );
  const savedInvoice = detail.value;
  const visibleColumns = cartColumns.columns;
  const [selectedSupplier, setSupplier] = useState<Supplier | null>(null);
  const supplier = selectedSupplier?.name || "";
  const [date, setDate] = useState(new Date().toLocaleDateString("en-CA"));
  const [reference, setReference] = useState(""),
    [search, filter] = useState(""),
    [entryLines, setLines] = useState<Line[]>([]);
  const lines = readOnly
    ? (savedInvoice?.items || []).map((item): Line => ({
        item_code: item.code, item_name: item.title, uom: item.uom, barcode: item.barcode,
        qty: String(item.qty), rate: String(item.rate), amount: item.amount,
      }))
    : entryLines;
  const [payments, setPayments] = useState<Payment[]>(
    workspace.tenders?.length
      ? [{ mode_of_payment: workspace.tenders[0], amount: "", reference: "" }]
      : [],
  );
  const [busy, working] = useState(false),
    [error, fail] = useState("");
  const term = useDelayed(search);
  const lookup = (term: string) =>
    rpc<ItemOption[]>(api + "lookup", {
      store,
      kind: "Item",
      purchase: 1,
      term,
    });
  const [checkout, setCheckout] = useState(false);
  const [showCatalog, setShowCatalog] = useState(false);
  const [page, setPage] = useState(0);
  const scanInput = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const catalog = useResource(
    () =>
      source || readOnly
        ? Promise.resolve({
            items: [] as ItemOption[],
            has_more: false,
            currency: workspace.currency,
          })
        : rpc<{ items: ItemOption[]; has_more: boolean; currency: string }>(
            "rms.api.retail_purchase_catalog.catalog",
            { store, term, start: page },
          ),
    [store, term, page, source, readOnly],
  );
  const editSearch = (value: string) => {
    filter(value);
    setPage(0);
  };
  const preview = useResource(
    () =>
      source
        ? rpc<(Omit<Line, "qty" | "rate"> & { qty: number; rate: number })[]>(
            "rms.api.retail_request_invoice.preview",
            { store, source_name: source },
          )
        : Promise.resolve([]),
    [store, source],
  );
  useEffect(() => {
    if (source && preview.value)
      setLines(
        preview.value.map((r) => ({
          ...r,
          qty: String(r.qty),
          maxQty: r.qty,
          rate: String(r.rate || ""),
        })),
      );
  }, [source, preview.value]);
  const items = lines.map((row) => ({
    item_code: row.item_code,
    qty: Number(row.qty),
    uom: row.uom,
    ...(buying ? { rate: Number(row.rate) } : {}),
    ...(source ? { material_request_item: row.material_request_item } : {}),
  }));
  const args = {
    store,
    party: supplier,
    items,
    date,
    source_name: source,
    reference,
  };
  const ready =
    !readOnly && buying &&
    supplier.trim() &&
    date &&
    items.length &&
    items.every((row) => row.qty > 0 && Number(row.rate) > 0);
  const signature = ready ? JSON.stringify(args) : "";
  const delayed = useDelayed(signature);
  const quote = useResource(
    async () =>
      delayed
        ? {
            ...(await rpc<{ total: number; currency: string }>(
              api + "purchase_quote",
              JSON.parse(delayed),
            )),
            signature: delayed,
          }
        : null,
    [delayed],
  );
  const verified = !!signature && quote.value?.signature === signature;
  const subtotal = items.reduce(
    (sum, row) => sum + row.qty * (row.rate || 0),
    0,
  );
  const total = savedInvoice?.total ?? (verified ? quote.value!.total : subtotal);
  const currency = savedInvoice?.currency ?? (verified ? quote.value!.currency : workspace.currency);
  const paid = payments.reduce((sum, row) => sum + Number(row.amount), 0);
  const change = (i: number, patch: Partial<Line>) =>
    setLines((rows) => rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  function add(item: ItemOption) {
    setLines((rows) => {
      const index = rows.findIndex(
        (r) => r.item_code === item.name && r.uom === item.uom,
      );
      return index < 0
        ? [
            ...rows,
            {
              item_code: item.name,
              item_name: item.title,
              barcode: item.barcode,
              uom: item.uom,
              qty: "1",
              rate: String(item.rate || ""),
            },
          ]
        : rows.map((r, n) =>
            n === index ? { ...r, qty: String(Number(r.qty) + 1) } : r,
          );
    });
    editSearch("");
    fail("");
  }
  async function scan(value: string) {
    if (!value.trim()) return;
    try {
      const found = await lookup(value.trim());
      const match =
        found.find(
          (r) =>
            r.barcode === value.trim() ||
            r.name.toLowerCase() === value.trim().toLowerCase(),
        ) || (found.length === 1 ? found[0] : undefined);
      if (match) add(match);
      else
        fail(
          found.length
            ? t("Select a matching item below.", "اختر صنفًا مطابقًا أدناه.")
            : t("Item not found.", "لم يتم العثور على الصنف."),
        );
    } catch (e) {
      fail(errorText(e));
    }
  }
  useKeyboardScanner(scanInput, !readOnly && !source && !busy && !checkout && !historyOpen && !cartColumns.menuOpen, (code, submit) => {
    editSearch(code);
    if (submit) void scan(code);
  });
  async function save(posted: boolean) {
    if (readOnly || !saved || busy || !lines.length || !form.current?.reportValidity()) return;
    if (buying && !supplier) {
      fail(t("Choose a supplier.", "اختر موردًا."));
      return;
    }
    working(true);
    fail("");
    try {
      const op = posted ? "post_purchase" : source ? "convert" : "create";
      const body = posted
        ? {
            ...args,
            expected_total: total,
            payments: payments
              .filter((r) => Number(r.amount) > 0)
              .map((r) => ({ ...r, amount: Number(r.amount) })),
          }
        : source
          ? {
              store,
              source_type: request,
              source_name: source,
              target: invoice,
              supplier,
              items,
              date,
              reference,
            }
          : {
              store,
              kind,
              party: supplier,
              items,
              date,
              ...(buying ? { reference } : {}),
            };
      const key = transactionId("document-" + op, body);
      const name = await rpc<string>(api + op, { ...body, request_id: key.id });
      key.completed();
      saved(name, posted);
    } catch (e) {
      fail(errorText(e));
    } finally {
      working(false);
    }
  }
  function confirmReplace() {
    if (busy) return false;
    if (
      (lines.length || supplier || reference || paid) &&
      !window.confirm(
        t(
          "Leave this entry and discard unsaved changes?",
          "هل تريد مغادرة المستند وتجاهل التعديلات غير المحفوظة؟",
        ),
      )
    )
      return false;
    return true;
  }
  useLayoutEffect(() => {
    if (!beforeReplace) return;
    beforeReplace.current = confirmReplace;
    return () => { beforeReplace.current = null; };
  });
  function leave(target?: string) {
    if (confirmReplace()) close(target);
  }
  const canPost =
    !readOnly && buying && (workspace.can_post_purchase ?? workspace.can_submit);
  function openPayment() {
    if (
      busy ||
      !canPost ||
      !lines.length ||
      !form.current?.reportValidity() ||
      !verified
    )
      return;
    fail("");
    setCheckout(true);
  }
  useEffect(() => {
    if (readOnly) return;
    function shortcuts(event: KeyboardEvent) {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        busy ||
        checkout ||
        historyOpen ||
        cartColumns.menuOpen ||
        document.querySelector(".pr-supplier-list") ||
        document.querySelector("dialog[open]")
      )
        return;
      if (event.key === "F2" && !source) {
        event.preventDefault();
        scanInput.current?.focus();
      } else if (event.key === "F9" && canPost) {
        event.preventDefault();
        openPayment();
      }
    }
    window.addEventListener("keydown", shortcuts);
    return () => window.removeEventListener("keydown", shortcuts);
  });
  const unitCount = lines.reduce((sum, line) => sum + Number(line.qty), 0);
  const query = readOnly ? search.trim().toLocaleLowerCase() : "";
  const matches = (line: Line) => [line.item_name, line.item_code, line.barcode]
    .some(value => value?.toLocaleLowerCase().includes(query));
  const noMatches = !!query && !lines.some(matches);
  return (
    <section
      class={readOnly ? "pr-register pr-readonly" : "pr-register"}
      aria-label={readOnly ? t("Purchase invoice", "فاتورة الشراء") : t("Purchasing register", "كاشير المشتريات")}
    >
      <form ref={form} class="pr-form" onSubmit={(e) => e.preventDefault()}>
        <header class="pr-toolbar">
          <div class="pr-identity">
            <span class="pr-emblem"><Icon name="package" size={23} /></span>
            <div>
              <h1>{readOnly ? t("Purchase invoice", "فاتورة الشراء") : t("Purchasing", "المشتريات")}</h1>
              <small dir="auto">{store}</small>
            </div>
          </div>
          {readOnly && (
            <button type="button" class="pr-history-btn pr-back" ref={backButton} onClick={() => close()}>
              <Icon name="arrowLeft" size={16} />{t("Back to invoices", "العودة إلى الفواتير")}
            </button>
          )}
          {!source && (
            <label class="pr-search">
              <Icon name="search" size={18} />
              <input
                ref={scanInput}
                aria-label={t("Find items", "بحث الأصناف")}
                placeholder={readOnly
                  ? t("Find an item on this invoice…", "ابحث عن صنف في هذه الفاتورة…")
                  : t("Scan barcode or search an item…", "امسح الباركود أو ابحث عن صنف…")}
                value={search}
                onInput={(e) => editSearch(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (!readOnly) void scan(e.currentTarget.value);
                  }
                }}
              />
              {!readOnly && <><kbd>F2</kbd><Icon name="barcode" size={17} /></>}
            </label>
          )}
          {source && (
            <span class="pr-origin">
              {t("Material request", "طلب مواد")} · {source}
            </span>
          )}
          {openList && (
            <button
              type="button"
              disabled={busy}
              class="pr-history-btn pr-back"
              ref={backButton}
              onClick={openList}
            >
              <Icon name="arrowLeft" size={16} />{listLabel}
            </button>
          )}
          {readOnly ? (
            <button type="button" class="pr-history-btn pr-print" disabled={!savedInvoice} onClick={() => window.print()}>
              <Icon name="printer" size={16} />{t("Print", "طباعة")}
            </button>
          ) : (
            <span class="pr-shift">
              <i />
              {t("Shift open", "الوردية مفتوحة")}
            </span>
          )}
        </header>
        <div class={"pr-workspace " + (source || readOnly ? "pr-from-request" : "")}>
          <div class="pr-cart">
            <div class="pr-document-head">
              <h2><Icon name={buying ? "receipt" : "list"} size={18} />
                {readOnly ? <bdi>{readOnlyInvoice}</bdi>
                  : buying ? t("Purchase invoice", "فاتورة شراء") : t("Material request", "طلب مواد")}
              </h2>
              {readOnly ? (
                <div class="pr-saved-status">
                  {savedInvoice && <span class={"rd-status status-" + savedInvoice.docstatus}>
                    {t(savedInvoice.status, statusArabic[savedInvoice.status] || savedInvoice.status)}
                  </span>}
                  <span class="pr-view-label"><Icon name="locked" size={14} />{t("Read only", "للقراءة فقط")}</span>
                </div>
              ) : <label class="pr-mode">
                <Icon name="receipt" size={17} />
                <select
                  aria-label={t("Purchase actions", "إجراءات المشتريات")}
                  value=""
                  disabled={busy}
                  onChange={(e) => {
                    const target = e.currentTarget.value;
                    e.currentTarget.value = "";
                    if (target) leave(target);
                  }}
                >
                  <option value="">
                    {buying
                      ? t("New purchase", "شراء جديد")
                      : t("Request items", "طلب أصناف")}
                  </option>
                  {workspace.create.includes(invoice) && (
                    <option value={invoice}>
                      {t("New purchase", "شراء جديد")}
                    </option>
                  )}
                  {workspace.create.includes(request) && (
                    <option value={request}>
                      {t("New material request", "طلب مواد جديد")}
                    </option>
                  )}
                </select>
              </label>}
            </div>
            <div class="pr-details">
              {buying && (
                <>
                  {readOnly ? (
                    <RecordValue label={t("Supplier", "المورد")} value={savedInvoice?.supplier} />
                  ) : <SupplierPicker
                    store={store}
                    t={t}
                    canCreate={!!workspace.can_create_supplier}
                    disabled={busy}
                    value={selectedSupplier}
                    change={(value) => {
                      setSupplier(value);
                      fail("");
                    }}
                  />}
                  {readOnly ? <RecordValue label={t("Supplier invoice no.", "رقم فاتورة المورد")} value={savedInvoice?.reference} /> : <label>
                    {t("Supplier invoice no.", "رقم فاتورة المورد")}
                    <input
                      value={reference}
                      placeholder={t("Optional", "اختياري")}
                      onInput={(e) => setReference(e.currentTarget.value)}
                    />
                  </label>}
                </>
              )}
              {readOnly ? <RecordValue label={t("Invoice date", "تاريخ الفاتورة")} value={savedInvoice?.date} /> : <label>
                {buying
                  ? t("Invoice date", "تاريخ الفاتورة")
                  : t("Required by", "مطلوب بحلول")}
                <input
                  type="date"
                  required
                  value={date}
                  onInput={(e) => setDate(e.currentTarget.value)}
                />
              </label>}
              {!source && !readOnly && (
                <button
                  class="pr-catalog-toggle"
                  type="button"
                  onClick={() => setShowCatalog(!showCatalog)}
                >
                  <Icon name="package" size={16} />
                  {t("Products", "الأصناف")}
                </button>
              )}
            </div>
            <div ref={cartColumns.scroll} class="pr-cart-scroll dynamic-cart">
              <table class="pr-table pr-custom-table" style={{ width: cartColumns.width }}>
                <colgroup>
                  {visibleColumns.map((column, index) => (
                    <col key={column.id} style={{ width: cartColumns.widths[index] }} />
                  ))}
                  {!readOnly && <col style={{ width: 44 }} />}
                </colgroup>
                <thead>
                  <tr>
                    {visibleColumns.map(cartColumns.header)}
                    {!readOnly && <th class="pr-row-actions" scope="col" aria-label={t("Actions", "الإجراءات")} />}
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, index) => (
                    <tr
                      key={readOnly ? index : line.material_request_item || line.item_code + line.uom}
                      class={query && !matches(line) ? "pr-screen-filtered" : undefined}
                    >
                      {visibleColumns.map((column) => {
                        const { id } = column;
                        const props = cartColumns.cellProps(column);
                        switch (id) {
                          case "index":
                            return (
                              <td key={id} {...props}>
                                {String(index + 1).padStart(2, "0")}
                              </td>
                            );
                          case "item":
                            return (
                              <td key={id} {...props}>
                                <div class="pr-item">
                                  <strong>{line.item_name}</strong>
                                  {!visibleColumns.some(
                                    (c) => c.id === "unit",
                                  ) && <small>{line.uom}</small>}
                                </div>
                              </td>
                            );
                          case "barcode":
                            return <td key={id} {...props}>{line.barcode || "—"}</td>;
                          case "qty":
                            return (
                              <td key={id} {...props}>
                                {readOnly ? <bdi>{line.qty}</bdi> : <div class="pr-step">
                                  <button
                                    type="button"
                                    disabled={Number(line.qty) <= 1}
                                    aria-label={t(
                                      "Decrease quantity",
                                      "تقليل الكمية",
                                    )}
                                    onClick={() =>
                                      change(index, {
                                        qty: String(
                                          Math.max(1, Number(line.qty) - 1),
                                        ),
                                      })
                                    }
                                  >
                                    −
                                  </button>
                                  <input
                                    aria-label={t("Quantity", "الكمية")}
                                    required
                                    type="number"
                                    step="any"
                                    min="0.000001"
                                    max={line.maxQty}
                                    value={line.qty}
                                    onInput={(e) =>
                                      change(index, {
                                        qty: e.currentTarget.value,
                                      })
                                    }
                                  />
                                  <button
                                    type="button"
                                    disabled={
                                      line.maxQty !== undefined &&
                                      Number(line.qty) >= line.maxQty
                                    }
                                    aria-label={t(
                                      "Increase quantity",
                                      "زيادة الكمية",
                                    )}
                                    onClick={() =>
                                      change(index, {
                                        qty: String(
                                          Math.min(
                                            line.maxQty ?? Infinity,
                                            Number(line.qty) + 1,
                                          ),
                                        ),
                                      })
                                    }
                                  >
                                    +
                                  </button>
                                </div>}
                              </td>
                            );
                          case "rate":
                            return (
                              <td key={id} {...props}>
                                {readOnly ? <bdi>{money(Number(line.rate))}</bdi> : <input
                                  class="pr-rate"
                                  aria-label={t("Unit cost", "تكلفة الوحدة")}
                                  type="number"
                                  step="any"
                                  min="0.000001"
                                  placeholder="0.00"
                                  required
                                  value={line.rate}
                                  onInput={(e) =>
                                    change(index, {
                                      rate: e.currentTarget.value,
                                    })
                                  }
                                />}
                              </td>
                            );
                          case "total":
                            return (
                              <td key={id} {...props} class="pr-line-total">
                                {money(line.amount ?? Number(line.qty) * Number(line.rate))}
                              </td>
                            );
                          case "code":
                            return <td key={id} {...props}>{line.item_code}</td>;
                          case "unit":
                            return <td key={id} {...props}>{line.uom}</td>;
                        }
                      })}
                      {!readOnly && <td class="pr-row-actions">
                        <button
                          class="pr-remove"
                          type="button"
                          aria-label={
                            t("Remove", "إزالة") + " " + line.item_name
                          }
                          onClick={() =>
                            setLines((rows) =>
                              rows.filter((_, n) => index !== n),
                            )
                          }
                        >
                          <Icon name="trash" size={15} />
                        </button>
                      </td>}
                    </tr>
                  ))}
                </tbody>
              </table>
              {cartColumns.options}
              {readOnly && (
                detail.error ? <Problem t={t} message={detail.error} retry={detail.reload} /> :
                !savedInvoice ? <p class="pr-view-message" role="status">{t("Loading invoice…", "جارٍ تحميل الفاتورة…")}</p> :
                noMatches || !lines.length ? <p class="pr-view-message" role="status">
                  {noMatches ? t("No matching items", "لا توجد أصناف مطابقة") : t("No items on this invoice", "لا توجد أصناف في هذه الفاتورة")}
                </p> : null
              )}
              {!readOnly && !lines.length && (
                <div class="pr-empty">
                  <div class="pr-empty-icon"><Icon name="package" size={32} /></div>
                  <strong>
                    {source
                      ? t("Open request items", "أصناف الطلب المفتوحة")
                      : t("No items added yet", "لم تُضف أصناف بعد")}
                  </strong>
                  <span>
                    {source
                      ? preview.value
                        ? t("No remaining quantities", "لا توجد كميات متبقية")
                        : t("Loading…", "جارٍ التحميل…")
                      : t(
                          "Scan an item or select it from Products.",
                          "امسح الباركود أو اختر صنفًا من القائمة.",
                        )}
                  </span>
                  {!source && <button type="button" class="pr-find" onClick={() => scanInput.current?.focus()}>
                    <Icon name="search" size={15} />{t("Find items", "بحث الأصناف")} <kbd>F2</kbd>
                  </button>}
                </div>
              )}
            </div>
            {preview.error && <Problem t={t} message={preview.error} />}
            {quote.error && signature === delayed && (
              <Problem t={t} message={quote.error} retry={quote.reload} />
            )}
            {error && !checkout && <Problem t={t} message={error} />}
            <TransactionFooter className="pr-footer">
              <div class="pr-lines">
                <strong>
                  {lines.length} {t("lines", "بنود")}
                </strong>
                <small>
                  {unitCount} {t("units", "وحدات")}
                </small>
              </div>
              {!readOnly && (buying ? (
                <button
                  class="pr-draft"
                  type="button"
                  disabled={busy || !lines.length || !!paid}
                  onClick={() => void save(false)}
                >
                  <Icon name="hold" size={15} />
                  {t("Save draft", "حفظ المسودة")}
                </button>
              ) : (
                <button
                  class="pr-pay"
                  type="button"
                  disabled={busy || !lines.length}
                  onClick={() => void save(false)}
                >
                  <Icon name="check" size={16} />
                  {t("Submit request", "اعتماد الطلب")}
                </button>
              ))}
              <div class="pr-payable">
                {buying && (!readOnly || savedInvoice) && (
                  <>
                    <small>
                      {verified || readOnly
                        ? t("Total", "الإجمالي")
                        : t("Subtotal", "المجموع")}
                    </small>
                    <strong>{money(total)}</strong>
                    <small>{currency}</small>
                  </>
                )}
              </div>
              {savedInvoice?.outstanding != null && (
                <div class="pr-invoice-balance">
                  <small>{t("Outstanding", "المبلغ المتبقي")}</small>
                  <strong><bdi>{money(savedInvoice.outstanding)} {currency}</bdi></strong>
                </div>
              )}
              {canPost && (
                <button
                  type="button"
                  class="pr-pay"
                  disabled={busy || !verified}
                  onClick={openPayment}
                >
                  <Icon name="creditcard" size={19} />
                  {t("Pay supplier", "دفع للمورد")}
                  <kbd>F9</kbd>
                </button>
              )}
            </TransactionFooter>
          </div>
          {!source && !readOnly && (
            <PurchaseProductShelf
              t={t}
              open={showCatalog}
              close={() => setShowCatalog(false)}
              count={lines.length}
            >
              <div class="pr-product-scroll">
                {catalog.error ? (
                  <Problem
                    t={t}
                    message={catalog.error}
                    retry={catalog.reload}
                  />
                ) : !catalog.value ? (
                  <p>{t("Loading…", "جارٍ التحميل…")}</p>
                ) : catalog.value.items.length === 0 ? (
                  <p>
                    {t(
                      "No matching purchase items",
                      "لا توجد أصناف شراء مطابقة",
                    )}
                  </p>
                ) : (
                  catalog.value.items.map((item) => {
                    const line = lines.find(
                      (r) => r.item_code === item.name && r.uom === item.uom,
                    );
                    return (
                      <button
                        class={"pr-product " + (line ? "pr-selected" : "")}
                        type="button"
                        key={item.name + item.uom}
                        onClick={() => add(item)}
                      >
                        <span class="pr-thumb">
                          <Icon name="package" size={21} />
                          {item.image && (
                            <img
                              alt=""
                              src={item.image}
                              loading="lazy"
                              onError={(e) => {
                                e.currentTarget.hidden = true;
                              }}
                            />
                          )}
                          {line && <b>{line.qty}</b>}
                        </span>
                        <span class="pr-product-name">
                          <strong>{item.title}</strong>
                          <small dir="auto">{[item.name !== item.title && item.name, item.uom].filter(Boolean).join(" · ")}</small>
                        </span>
                        {item.rate != null && (
                          <span class="pr-catalog-price">
                            <strong>{money(item.rate)}</strong>
                            <small>{catalog.value?.currency}</small>
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
              {(page > 0 || catalog.value?.has_more) && (
                <div class="pr-pages">
                  <button
                    type="button"
                    disabled={page === 0}
                    onClick={() => setPage(0)}
                  >
                    {t("First page", "الصفحة الأولى")}
                  </button>
                  <button
                    type="button"
                    disabled={!catalog.value?.has_more}
                    onClick={() =>
                      setPage(page + (catalog.value?.items.length || 0))
                    }
                  >
                    {t("Next", "التالي")}
                  </button>
                </div>
              )}
            </PurchaseProductShelf>
          )}
        </div>
      </form>
      {checkout && (
        <ActivityDialog
          title={t("Pay supplier", "دفع للمورد")}
          close={() => {
            setCheckout(false);
            fail("");
          }}
          busy={busy}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy && verified && Math.round((total - paid) * 100) >= 0)
                void save(true);
            }}
          >
            <div class="pw-total">
              <span>
                {selectedSupplier?.title} · {t("Invoice total", "إجمالي الفاتورة")}
              </span>
              <strong>
                {money(total)} <small>{currency}</small>
              </strong>
            </div>
            <fieldset class="pr-pay-fields" disabled={busy}>
              <PaymentFields
                workspace={workspace}
                payments={payments}
                set={setPayments}
                t={t}
              />
            </fieldset>
            {!workspace.tenders.length && (
              <p class="pr-pay-hint">
                {t(
                  "No payment methods available for this shift. You can post this invoice unpaid.",
                  "لا توجد طرق دفع متاحة في هذه الوردية. يمكنك ترحيل الفاتورة دون دفع.",
                )}
              </p>
            )}
            <div class="pw-bal">
              <span>{t("Total paid", "إجمالي المدفوع")}</span>
              <b>{money(paid)}</b>
              <strong>{t("Remaining payable", "المتبقي للمورد")}</strong>
              <strong>{money(total - paid)}</strong>
            </div>
            {error && <Problem t={t} message={error} />}
            <div class="pw-actions">
              <button
                type="button"
                disabled={busy}
                class="button secondary"
                onClick={() => {
                  setCheckout(false);
                  fail("");
                }}
              >
                {t("Back to cart", "العودة للسلة")}
              </button>
              <button
                type="submit"
                class="button primary"
                disabled={
                  busy || !verified || Math.round((total - paid) * 100) < 0
                }
              >
                {t("Post purchase", "ترحيل الشراء")}
              </button>
            </div>
          </form>
        </ActivityDialog>
      )}
    </section>
  );
}
