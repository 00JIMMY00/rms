import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { HistorySearch, RecordValue, TransactionFooter, TransactionHeading } from "./TransactionLayout";
import { registerPath } from "./routes";
import { Icon } from "./Icon";
import { rpc } from "./api";
import {
  Metric,
  Problem,
  errorText,
  useResource,
  type SecondaryProps,
  type Translate,
} from "./SecondaryShared";

interface Till {
  deposit_options?: Record<string,string[]>;
  movements: { reference: string; title: string; date: string; method: string; amount: number }[];
  methods: string[];
  can_make_payment_entry: boolean;
}
interface ExpenseContext {
  categories: { name: string; title: string }[];
  pending_expenses: {
    name: string;
    expense_category: string;
    amount: number;
    mode_of_payment: string;
  }[];
  approvers: { user: string; full_name: string }[];
}
interface Booking {
  name: string;
  guest_name: string;
  dining_table: string;
  starts_at: string;
  status: string;
}

function PendingApproval({
  expense,
  approvers,
  t,
  done,
}: {
  expense: ExpenseContext["pending_expenses"][number];
  approvers: ExpenseContext["approvers"];
  t: Translate;
  done: () => void;
}) {
  const [manager, setManager] = useState(approvers[0]?.user || "");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  async function act(redeem: boolean) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (redeem) {
        await rpc("redeem_shift_expense_approval_code", { expense_name: expense.name, code });
        done();
      } else {
        await rpc("request_shift_expense_approval_code", {
          expense_name: expense.name,
          approver: manager,
          resend: Number(sent),
        });
        setSent(true);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>
        {expense.name} · {expense.amount} · {t("Pending approval", "بانتظار الاعتماد")}
      </summary>
      <div class="activity-form">
        <label class="secondary-field">
          <span>{t("Manager", "المدير")}</span>
          <select
            value={manager}
            onChange={(e) => {
              setManager(e.currentTarget.value);
              setSent(false);
              setCode("");
            }}
          >
            {approvers.map((row) => (
              <option key={row.user} value={row.user}>
                {row.full_name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          class="secondary-button"
          disabled={busy || !manager}
          onClick={() => void act(false)}
        >
          {sent ? t("Resend code", "إعادة إرسال الرمز") : t("Request approval code", "طلب رمز الاعتماد")}
        </button>
        <label class="secondary-field">
          <span>{t("Approval code", "رمز الاعتماد")}</span>
          <input
            value={code}
            inputMode="numeric"
            autoComplete="off"
            onInput={(e) => setCode(e.currentTarget.value)}
          />
        </label>
        <button
          type="button"
          class="secondary-button"
          disabled={!code || busy}
          onClick={() => void act(true)}
        >
          {t("Post expense", "ترحيل المصروف")}
        </button>
        {error && <Problem t={t} message={error} />}
      </div>
    </details>
  );
}

export function PaymentActivity({
  store,
  sessionName,
  openSession,
  lang,
  currency,
  permissions,
  page,
  route,
}: SecondaryProps) {
  const t: Translate = (en, ar) => (lang === "ar" ? ar : en);
  const canReceive = permissions?.can_view_tables !== false && permissions?.can_checkout !== false;
  const requestedMode = route.section;
  const direction = requestedMode === "deposit" ? "deposit"
    : requestedMode === "pay" || page === "expenses" || !canReceive ? "pay" : "receive";
  const [party, setParty] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [method, setMethod] = useState("");
  const activity = route.params.get("activity");
  const filter = activity === "received" ? "receive" : activity === "paid" ? "pay" : "all";
  const entry = ["receive", "pay", "deposit"].includes(requestedMode) || page === "expenses";
  const reference = route.params.get("record");
  const [search, setSearch] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const target = !reference && origin.current?.isConnected && origin.current.getClientRects().length
      ? origin.current : heading.current;
    target?.focus({ preventScroll: true });
    if (!reference) origin.current = null;
  }, [reference, entry]);
  const [showCount, setShowCount] = useState(30);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const requestId = useRef<{ fingerprint: string; id: string }>();
  const ledger = useResource(
    () =>
      sessionName
        ? rpc<Till>("rms.api.retail_activity.till_activity", { store })
        : Promise.resolve(null),
    [store, sessionName]
  );
  const expenses = useResource(
    () =>
      entry && sessionName && direction === "pay"
        ? rpc<ExpenseContext>("get_expense_context")
        : Promise.resolve(null),
    [entry, sessionName, direction]
  );
  const bookings = useResource(
    () =>
      entry && sessionName && direction === "receive" && canReceive
        ? rpc<Booking[]>("rms.api.table_service.get_reservations", { store })
        : Promise.resolve(null),
    [entry, store, sessionName, direction, canReceive]
  );
  const movements = ledger.value?.movements || [];
  const received = movements.filter((row) => row.amount > 0),
    paid = movements.filter((row) => row.amount < 0);
  const income = received.reduce((n, row) => n + Number(row.amount), 0),
    payouts = paid.reduce((n, row) => n - Number(row.amount), 0);
  const fmt = new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const term = search.trim().toLocaleLowerCase();
  const filtered = filter === "all" ? movements : filter === "receive" ? received : paid;
  const shown = filtered.filter(row => !term || [row.reference, row.title, row.method].some(value => value?.toLocaleLowerCase().includes(term)));
  const record = movements.filter(row => row.reference === reference);
  const money = (value: number) => fmt.format(value) + " " + currency;
  const isDeposit = direction === "deposit";
  const methods = isDeposit ? Object.keys(ledger.value?.deposit_options || {}) : ledger.value?.methods || [];
  const mode = methods.includes(method) ? method : methods[0] || "";
  const isReceive = direction === "receive";
  const choices = isReceive
    ? bookings.value
        ?.filter((r) => r.status === "Reserved")
        .map((r) => ({
          name: r.name,
          title: r.guest_name + " · " + r.dining_table + " · " + r.starts_at.slice(0, 16),
        }))
    : isDeposit ? (ledger.value?.deposit_options?.[mode] || []).map(name=>({name,title:name})) : expenses.value?.categories;

  async function save() {
    if (lock.current || !sessionName || !mode || !party || Number(amount) <= 0) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      let message: string;
      const fingerprint = JSON.stringify([sessionName, direction, party, amount, mode, note]);
      if (requestId.current?.fingerprint !== fingerprint) {
        requestId.current = {
          fingerprint,
          id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
            byte.toString(16).padStart(2, "0")
          ).join(""),
        };
      }
      if (isReceive) {
        const result = await rpc<{ name: string }>("rms.reservation_payments.transact", {
          reservation: party,
          kind: "Receive",
          amount: Number(amount),
          mode_of_payment: mode,
          request_id: requestId.current.id,
          remarks: note,
        });
        message = t("Deposit recorded", "تم تسجيل العربون") + " · " + result.name;
        requestId.current = undefined;
      } else {
        const result = await rpc<{ name: string; requires_approval: boolean }>("rms.api.retail_till.move", {
          kind:isDeposit ? "Till Deposit" : "Till Expense",session_name:sessionName,request_id:requestId.current.id,target:party,
          amount: Number(amount),
          method: mode,
          note,
        });
        message =
          (result.requires_approval
            ? t("Pending manager approval", "بانتظار اعتماد المدير")
            : isDeposit ? t("Till deposit posted","تم ترحيل الإيداع") : t("Expense posted", "تم ترحيل المصروف")) +
          " · " +
          result.name;
        expenses.reload();
      }
      requestId.current = undefined;
      setAmount("");
      setNote("");
      setNotice(message);
      ledger.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function paymentPath(mode: string, activityFilter: string) {
    const path = mode ? registerPath("payments", mode) : registerPath("payments");
    return activityFilter === "all" ? path : path + "?activity=" + (activityFilter === "receive" ? "received" : "paid");
  }
  useEffect(() => {
    setParty("");
    setAmount("");
    setNote("");
    setError("");
    setNotice("");
  }, [direction, requestedMode]);
  useEffect(() => setShowCount(30), [filter, search]);
  const setMode = (value: string) => route.go(paymentPath(value, filter));
  return (
    <section class="pi-screen payment-screen">
      <div class="pi-inner">
      <TransactionHeading heading={heading} title={reference || (entry ? t("New payment", "دفعة جديدة") : t("Payments", "المدفوعات"))}
        context={[store, sessionName].filter(Boolean).join(" · ")} icon="wallet">
        {openSession && <button type="button" class="button secondary" disabled={busy} onClick={openSession}>
          {t("Cashier session", "وردية الكاشير")}
        </button>}
        {entry || reference ? <button type="button" disabled={busy} class="button secondary"
          onClick={() => route.go(paymentPath(reference ? requestedMode : "", filter), { up: true })}>
          {reference && entry ? t("Back to entry", "العودة للإدخال") : t("Payment history", "سجل المدفوعات")}
        </button> : sessionName && <button type="button" class="button primary" onClick={() => setMode(canReceive ? "receive" : "pay")}>
          <Icon name="plus" size={16} />{t("New payment", "دفعة جديدة")}
        </button>}
      </TransactionHeading>
      {ledger.error && <Problem t={t} message={ledger.error} retry={ledger.reload} />}
      <details class="payment-summary" hidden={entry || !!reference || !sessionName}>
        <summary>{t("Session totals", "إجماليات الوردية")}</summary>
      <div class="secondary-metrics secondary-metrics-three">
        <Metric
          featured
          icon="wallet"
          label={t("Net movement", "صافي الحركة")}
          value={ledger.value ? fmt.format(income - payouts) : "—"}
          foot={currency}
        />
        <Metric
          icon="plus"
          label={t("Money received", "إجمالي المقبوضات")}
          value={ledger.value ? fmt.format(income) : "—"}
          foot={received.length + " " + t("receipts", "سندات قبض")}
        />
        <Metric
          icon="minus"
          label={t("Money paid", "إجمالي المدفوعات")}
          value={ledger.value ? fmt.format(payouts) : "—"}
          foot={paid.length + " " + t("payments", "سندات صرف")}
        />
      </div>
      </details>
      {reference && sessionName && <section class="payment-record rh-history">
        {record.length ? <>
          {record.map((row, i) => <div class="payment-values" key={i}>
            <RecordValue label={t("Direction", "الاتجاه")} value={row.amount < 0 ? t("Paid", "صرف") : t("Received", "قبض")} />
            <RecordValue label={t("Party or category", "الطرف أو الفئة")} value={row.title} />
            <RecordValue label={t("Amount", "المبلغ")} value={money(Math.abs(row.amount))} />
            <RecordValue label={t("Payment method", "طريقة الدفع")} value={row.method} />
            <RecordValue label={t("Date", "التاريخ")} value={row.date.slice(0, 16)} />
          </div>)}
          <TransactionFooter><span>{t("Net movement", "صافي الحركة")}</span><strong><bdi>{money(record.reduce((sum, row) => sum + row.amount, 0))}</bdi></strong></TransactionFooter>
        </> : !ledger.error && <p class="rh-empty" role="status">{ledger.value ? t("Payment unavailable in this session", "الدفعة غير متاحة في هذه الوردية") : t("Loading…", "جارٍ التحميل…")}</p>}
      </section>}
      {!sessionName ? (
        <div class="secondary-panel secondary-empty">
          <Icon name="wallet" />
          <h3>{t("Open a cashier session to record payments.", "افتح وردية لتسجيل المدفوعات.")}</h3>
        </div>
      ) : (
        <div class={"payment-workspace" + (entry ? " payment-entry" : "")} hidden={!!reference}>
          <form
            class="payment-form" hidden={!entry}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div class="secondary-direction">
              <button
                type="button"
                aria-pressed={isReceive} class={isReceive ? "is-active" : ""}
                disabled={!canReceive || busy}
                onClick={() => setMode("receive")}
              >
                <Icon name="plus" size={17} />
                {t("Receive", "قبض")}
              </button>
              <button
                type="button"
                aria-pressed={direction === "pay"} class={direction==="pay" ? "is-active" : ""}
                disabled={busy}
                onClick={() => setMode("pay")}
              >
                <Icon name="minus" size={17} />
                {t("Pay", "صرف")}
              </button>
              {Object.keys(ledger.value?.deposit_options || {}).length > 0 && <button type="button" disabled={busy} aria-pressed={isDeposit} class={isDeposit ? "is-active" : ""} onClick={()=>setMode("deposit")}>{t("Deposit out","إيداع من الدرج")}</button>}
            </div>
            <label class="secondary-field">
              <span>
                {isReceive
                  ? t("Reservation deposit", "عربون الحجز")
                  : isDeposit ? t("Destination account","حساب الإيداع") : t("Expense category", "نوع المصروف")}
              </span>
              <div class="secondary-select-wrap">
                <select
                  required
                  disabled={busy}
                  value={party}
                  onChange={(e) => setParty(e.currentTarget.value)}
                >
                  <option value="">
                    {isReceive
                      ? t("Select reservation", "اختَر حجزًا")
                      : isDeposit ? t("Select destination account","اختر حساب الإيداع") : t("Select category", "اختَر نوع المصروف")}
                  </option>
                  {choices?.map((row) => (
                    <option value={row.name} key={row.name}>
                      {row.title}
                    </option>
                  ))}
                </select>
                <Icon name="chevronDown" size={15} />
              </div>
            </label>
            {(isReceive ? bookings.error : expenses.error) && (
              <Problem
                message={isReceive ? bookings.error : expenses.error}
                t={t}
                retry={isReceive ? bookings.reload : expenses.reload}
              />
            )}
            {choices?.length === 0 && (
              <p class="secondary-form-message">
                {isReceive
                  ? t("No upcoming reservations at this store.", "لا توجد حجوزات قادمة في هذا الفرع.")
                  : isDeposit ? t("Set up a separate back-office Cash or Bank account in this company’s currency.", "أضف حساب خزينة أو بنك منفصلاً بعملة الشركة.") : t("No expense categories are configured.", "لم يتم إعداد أنواع المصروفات.")}
              </p>
            )}
            <label class="secondary-field secondary-amount-field">
              <span>{t("Amount", "المبلغ")}</span>
              <div>
                <span>{currency}</span>
                <input
                  required
                  disabled={busy}
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  step="0.01"
                  placeholder="0.00"
                  value={amount}
                  onInput={(e) => setAmount(e.currentTarget.value)}
                />
              </div>
            </label>
            <fieldset class="secondary-methods">
              <legend>{t("Payment method", "طريقة الدفع")}</legend>
              {methods.map((v) => (
                <button
                  key={v}
                  disabled={busy}
                  type="button"
                  class={mode === v ? "is-active" : ""}
                  aria-pressed={mode === v}
                  onClick={() => {setMethod(v); if(isDeposit) setParty("");}}
                >
                  <Icon name="wallet" size={18} />
                  {v}
                  {mode === v && <Icon name="check" size={13} />}
                </button>
              ))}
            </fieldset>
            <label class="secondary-field">
              <span>
                {t("Note", "ملاحظة")}
                <em>{t("Optional", "اختياري")}</em>
              </span>
              <textarea
                rows={2}
                disabled={busy}
                value={note}
                onInput={(e) => setNote(e.currentTarget.value)}
                placeholder={t("What is this payment for?", "وصف مختصر للعملية")}
              />
            </label>
            {error && <Problem message={error} t={t} />}
            {notice && (
              <p class="secondary-form-message" role="status">
                {notice}
              </p>
            )}
            {ledger.value?.can_make_payment_entry && (
              <a target="_blank" rel="noopener" href="/app/payment-entry/new-payment-entry-1">
                {t(
                  "Customer, supplier or employee payment in ERPNext",
                  "سند قبض أو صرف لعميل أو مورد أو موظف في ERPNext"
                )}
              </a>
            )}
            {direction==="pay" &&
              expenses.value?.pending_expenses.map((row) => (
                <PendingApproval
                  key={row.name}
                  t={t}
                  expense={row}
                  approvers={expenses.value!.approvers}
                  done={() => {
                    expenses.reload();
                    ledger.reload();
                  }}
                />
              ))}
            <TransactionFooter>
              <span>{t("Amount", "المبلغ")} <strong><bdi>{money(Number(amount) || 0)}</bdi></strong></span>
            <button
              class="button primary"
              disabled={busy || !mode}
            >
              <Icon name="check" size={18} />
              {isReceive ? t("Record receipt", "تسجيل سند قبض") : isDeposit ? t("Post deposit","ترحيل الإيداع") : t("Record payment", "تسجيل سند صرف")}
            </button>
            </TransactionFooter>
          </form>
          <section class="rh-history payment-history" aria-label={t("Transaction history", "سجل الحركات")}>
            {entry && <h2>{t("Recent transactions", "أحدث الحركات")}</h2>}
            <div class="rh-tools">
              <HistorySearch label={t("Search", "بحث")} value={search} change={setSearch}
                placeholder={t("Party, reference, or method", "الطرف أو المرجع أو طريقة الدفع")} />
              <label class="rh-filter">{t("Direction", "الاتجاه")}
                <select value={filter} onChange={e => route.go(paymentPath(requestedMode, e.currentTarget.value))}>
                  <option value="all">{t("All", "الكل")}</option><option value="receive">{t("Received", "المقبوضات")}</option>
                  <option value="pay">{t("Paid", "المدفوعات")}</option>
                </select>
              </label>
            </div>
            {shown.length > 0 ? <div class="rh-scroll" role="region" tabIndex={0} aria-label={t("Transactions", "الحركات")}>
              <table><thead><tr>
                {[t("Reference", "المرجع"), t("Party or category", "الطرف أو الفئة"), t("Date", "التاريخ"), t("Payment method", "طريقة الدفع"), t("Amount", "المبلغ")].map(label => <th scope="col" key={label}>{label}</th>)}
              </tr></thead><tbody>
                {shown.slice(0, showCount).map((row, i) => {
                  const params = new URLSearchParams(route.params);
                  params.set("record", row.reference);
                  const target = registerPath("payments", ...(requestedMode ? [requestedMode] : [])) + "?" + params;
                  return <tr key={row.reference + i}>
                    <td><a class="rh-record" href={target} onClick={e => {
                      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      origin.current = e.currentTarget;
                      route.go(target);
                    }}><bdi>{row.reference}</bdi></a></td>
                    <td><bdi>{row.title}</bdi></td>
                    <td><bdi>{row.date.slice(0, 16)}</bdi></td>
                    <td>{row.method}</td>
                    <td><bdi>{row.amount > 0 ? "+" : ""}{money(row.amount)}</bdi></td>
                  </tr>;
                })}
              </tbody></table>
            </div> : !ledger.error && <p class="rh-empty" role="status">{!ledger.value ? t("Loading transactions…", "جارٍ تحميل الحركات…") :
              movements.length ? t("No matching transactions", "لا توجد حركات مطابقة") : t("No transactions yet", "لا توجد حركات بعد")}</p>}
            {shown.length > showCount && <footer><button class="button secondary" onClick={() => setShowCount(count => count + 30)}>
              {t("Show more", "عرض المزيد")}
            </button></footer>}
          </section>
        </div>
      )}
      </div>
    </section>
  );
}
