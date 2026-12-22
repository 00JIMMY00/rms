import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "./Icon";
import { OrderModal } from "./OrderDialogs";
import { printScope, rpc, transactionId } from "./api";

interface PrintJob {
  name: string;
  printer: string;
  status: string;
  ahead: number;
  error?: string;
  next_attempt?: string;
}
interface Receipt {
  local_usb?: boolean;
  local_receipt?: LocalSlip;
  invoice: string;
  store: string;
  customer: string;
  guest?: string;
  date: string;
  time: string;
  currency: string;
  base_currency?: string;
  base_total: number;
  conversion_rate: number;
  items: {
    title: string;
    qty: number;
    amount: number;
    uom?: string;
    notes?: string;
    batch?: string;
    serials?: string;
  }[];
  subtotal: number;
  discount: number;
  tax: number;
  rounding: number;
  total: number;
  received: number;
  loyalty_points?: number;
  loyalty_value?: number;
  change: number;
  cash_change: boolean;
  outstanding: number;
  due_date?: string;
  at_sale?: number;
  written_off?: number;
  payments: { mode_of_payment: string; amount: number }[];
}
const format = new Intl.NumberFormat("en-EG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  .format;

export function ReceiptDialog({
  order,
  invoice,
  success = false,
  conflict,
  initialSlip,
  printable,
  onClose,
  t,
}: {
  order: string;
  invoice: string;
  success?: boolean;
  conflict?: string;
  initialSlip?: LocalSlip;
  printable: boolean;
  onClose: () => void;
  t: (en: string, ar: string) => string;
}) {
  const [details, setDetails] = useState<Receipt>();
  const [error, setError] = useState("");
  const [version, reload] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    setDetails(undefined);
    rpc<Receipt>("rms.api.retail_receipt.get_receipt", {
      order_name: order, invoice_name: invoice, include_local_slip: printable && !initialSlip ? 1 : 0,
    })
      .then((data) => {
        if (active) setDetails(data);
      })
      .catch((err) => {
        if (active) setError(String(err.message || err));
      });
    return () => {
      active = false;
    };
  }, [order, invoice, version, printable, initialSlip]);
  return (
    <OrderModal
      title={success ? t("Sale recorded", "تم تسجيل البيع") : t("Invoice details", "تفاصيل الفاتورة")}
      subtitle={success ? t("Ready for your next customer.", "جاهز لعميلك التالي.") : invoice}
      className="receipt-modal"
      onClose={onClose}
    >
      {conflict && <p class="order-error" role="alert">{conflict}</p>}
      {success && (
        <div class="success-mark">
          <Icon name="check" size={28} />
        </div>
      )}
      {success && details && details.change > 0 && <div class="receipt-change">
        <span>{details.cash_change ? t("Change due in cash", "الباقي للعميل نقدًا") : t("Change due", "الباقي للعميل")}</span>
        <strong dir="ltr">{format(details.change)} {details.currency}</strong>
      </div>}
      {details ? (
        <div class="receipt-paper" id="printable-receipt">
          <div class="receipt-brand">
            shift<span>POS</span>
          </div>
          <p>ARAB ERP · {details.store}</p>
          <div class="receipt-meta">
            <span>{details.invoice}</span>
            <span dir="ltr">
              {details.date} · {details.time}
            </span>
          </div>
          <div class="receipt-customer">
            {[details.customer, details.guest].filter(Boolean).join(" · ")}
          </div>
          <div class="receipt-items">
            {details.items.map((line, i) => (
              <div key={i}>
                <span>
                  {line.title}{" "}
                  <small>
                    × {line.qty} {line.uom}
                  </small>
                  {(line.notes || line.batch || line.serials) && (
                    <small class="receipt-line-options">
                      {[line.batch, line.serials, line.notes].filter(Boolean).join(" · ")}
                    </small>
                  )}
                </span>
                <b>{format(line.amount)}</b>
              </div>
            ))}
          </div>
          <div class="receipt-totals">
            <div>
              <span>{t("Subtotal", "المجموع")}</span>
              <span>{format(details.subtotal)}</span>
            </div>
            {!!details.discount && (
              <div>
                <span>{t("Discount", "الخصم")}</span>
                <span>− {format(details.discount)}</span>
              </div>
            )}
            {!!details.tax && (
              <div>
                <span>{t("Tax", "الضريبة")}</span>
                <span>{format(details.tax)}</span>
              </div>
            )}
            {!!details.rounding && (
              <div>
                <span>{t("Rounding", "التقريب")}</span>
                <span>{format(details.rounding)}</span>
              </div>
            )}
            <div class="receipt-grand">
              <b>{t("Total", "الإجمالي")}</b>
              <b>
                {format(details.total)} {details.currency}
              </b>
            </div>
            {details.base_currency && details.base_currency !== details.currency && <div>
              <span>1 {details.currency} = {details.conversion_rate} {details.base_currency}</span>
              <b>{format(details.base_total)} {details.base_currency}</b>
            </div>}
          </div>
          <div class="receipt-payment-lines" aria-label={t("Payment breakdown", "تفاصيل الدفع")}>
            {details.payments.map((row) => (
              <div key={row.mode_of_payment}>
                <span>{row.mode_of_payment}</span>
                <b>
                  {format(row.amount)} {details.currency}
                </b>
              </div>
            ))}
            {!!details.loyalty_value && <div><span>{t("Loyalty points", "نقاط الولاء")} · {details.loyalty_points}</span><b>{format(details.loyalty_value)} {details.currency}</b></div>}
            {!!details.at_sale && (
              <>
                <div>
                  <span>{t("On account at checkout", "على الحساب عند البيع")}</span>
                  <b>
                    {format(details.at_sale)} {details.currency}
                  </b>
                </div>
                <div>
                  <span>{t("Settled to date", "المسدد حتى الآن")}</span>
                  <b>
                    {format(details.total - details.outstanding - (details.written_off || 0))} {details.currency}
                  </b>
                </div>
                {!!details.written_off && <div><span>{t("Written off", "رصيد مشطوب")}</span>
                  <b>{format(details.written_off)} {details.currency}</b></div>}
                <div>
                  <span>{t("Current balance", "الرصيد الحالي")}</span>
                  <b>
                    {format(details.outstanding)} {details.currency}
                  </b>
                </div>
                {details.outstanding > 0 && (
                  <div>
                    <span>{t("Due date", "تاريخ الاستحقاق")}</span>
                    <span>{details.due_date}</span>
                  </div>
                )}
              </>
            )}
            {details.change > 0 && (
              <>
                <div>
                  <span>{t("Amount received", "المبلغ المستلم")}</span>
                  <span>
                    {format(details.received)} {details.currency}
                  </span>
                </div>
                <div>
                  <span>
                    {details.cash_change
                      ? t("Change returned · cash", "الباقي نقدًا")
                      : t("Change returned", "الباقي المسترد")}
                  </span>
                  <span>
                    {format(details.change)} {details.currency}
                  </span>
                </div>
              </>
            )}
          </div>
          <div class="receipt-footer">
            <span>
              {details.outstanding > 0 && details.outstanding < details.total
                ? t("Partially settled", "مسددة جزئيا")
                : details.outstanding > 0
                  ? t("Unpaid", "غير مسددة")
                  : t("Paid", "مدفوعة")}
              {details.payments.length > 0 &&
                " · " + details.payments.map((row) => row.mode_of_payment).join(" + ")}
            </span>
          </div>
          <div class="receipt-barcode" aria-hidden="true" />
          <p>{t("Thank you. See you again!", "شكرًا لزيارتك. نراك قريبًا!")}</p>
        </div>
      ) : (
        <div class="modal-body">
          <strong>{invoice}</strong>
          {error ? (
            <>
              <p role="alert">{error}</p>
              <button class="button secondary" onClick={() => reload((n) => n + 1)}>
                {t("Retry", "إعادة المحاولة")}
              </button>
            </>
          ) : (
            <p role="status">{t("Loading receipt…", "جارٍ تحميل الإيصال…")}</p>
          )}
        </div>
      )}
      <ReceiptPrintControls order={order} invoice={invoice} printable={printable} t={t} details={details} initialSlip={initialSlip}>
        <button class="button primary" data-autofocus={success || undefined} onClick={onClose}>
          {success ? t("Next sale", "البيع التالي") : t("Done", "تم")}
        </button>
      </ReceiptPrintControls>
    </OrderModal>
  );
}

export function ReceiptPrintControls({order, invoice, returnName, printable, t, children, details, initialSlip}: {
  order: string; invoice: string; returnName?: string; printable: boolean; details?: Receipt; initialSlip?: LocalSlip;
  t: (en: string, ar: string) => string; children?: ComponentChildren;
}) {
  const [printError, setPrintError] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [html, setHTML] = useState("");
  const frame = useRef<HTMLIFrameElement>(null);
  const printLock = useRef(false);
  const [route, setRoute] = useState<{printer?: string; job?: PrintJob}>();
  const [returnDetails, setReturnDetails] = useState<Receipt>();
  const [localJob, setLocalJob] = useState<LocalPrintJob>();
  const receipt = details || returnDetails;
  const slip = initialSlip || receipt?.local_receipt;
  const local = !!slip || !!receipt?.local_usb || window.rmsLocalPrint?.enabled();
  const contentReady = !!receipt || !!initialSlip;
  const job = route?.job;
  useEffect(() => {
    if (!returnName) return;
    let active = true;
    rpc<Receipt>("rms.api.retail_receipt.get_receipt", {order_name: order, invoice_name: invoice, return_name: returnName})
      .then(value => { if (active) setReturnDetails(value); })
      .catch(err => { if (active) setPrintError(String(err.message || err)); });
    return () => { active = false; };
  }, [order, invoice, returnName]);
  useEffect(() => {
    if (!slip) return;
    let active = true;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void window.rmsLocalPrint.latest(printScope(slip.store), slip.id).then(latest => {
        if (active && request === revision) setLocalJob(latest);
      }).catch(err => { if (active && request === revision) setPrintError(String(err.message || err)); });
    };
    refresh();
    void window.rmsLocalPrint.resume(printScope(slip.store)).catch(err => { if (active) setPrintError(String(err)); });
    window.addEventListener("rms-local-print", refresh);
    return () => { active = false; window.removeEventListener("rms-local-print", refresh); };
  }, [slip]);

  useEffect(() => {
    let active = true;
    setRoute(undefined);
    if (!contentReady || local) return;
    rpc<{printer?: string; job?: PrintJob}>("rms.api.thermal_print.receipt",
      {order_name: order, invoice_name: invoice, return_name: returnName, lookup: 1})
      .then(result => { if (active) setRoute(prev => prev?.job ? prev : result); })
      .catch(err => { if (active) setPrintError(String(err.message || err)); });
    return () => { active = false; };
  }, [order, invoice, returnName, contentReady, local]);
  useEffect(() => {
    if (!job || !["Queued", "Printing"].includes(job.status)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const update = await rpc<PrintJob>("rms.api.thermal_print.status", {name: job.name});
        if (active) {
          setRoute(prev => ({...prev, job: update}));
          if (["Queued", "Printing"].includes(update.status)) timer = setTimeout(poll, 1800);
        }
      } catch {
        if (active) timer = setTimeout(poll, 5000);
      }
    };
    timer = setTimeout(poll, 700);
    return () => { active = false; clearTimeout(timer); };
  }, [job?.name, job?.status]);
  const jobLabel = (state: string) => ({
    "Print dialog requested": t("Print dialog requested", "تم طلب نافذة الطباعة"),
    Queued: t("Queued", "في الانتظار"), Printing: t("In progress", "قيد الطباعة"),
    Submitted: t("Submitted · output unverified", "أُرسل للطباعة · لم يُتحقق من خروجه"),
    "Sent to printer": t("Submitted · output unverified", "أُرسل للطباعة · لم يُتحقق من خروجه"),
    Failed: t("Failed", "فشلت الطباعة"),
    "Check printer": t("Check printer", "تحقق من الطابعة"), Printed: t("Printed", "تمت الطباعة"),
  }[state] || state);
  function printFrame() {
    try {
      frame.current?.contentWindow?.print();
    } catch (err) {
      setPrintError(String(err));
    } finally {
      setPreparing(false);
      printLock.current = false;
    }
  }
  async function print() {
    if (printLock.current) return;
    printLock.current = true;
    setPreparing(true);
    setPrintError("");
    if (local && slip) {
      try {
        const action = localJob?.status === "Failed" ? "retry" : localJob ? "copy" : "original";
        const result = await window.rmsLocalPrint.print(printScope(slip.store), slip, action, localJob?.name);
        setLocalJob(result);
        if (result.error) setPrintError(result.error);
      } catch (err) { setPrintError(String(err instanceof Error ? err.message : err)); }
      finally { setPreparing(false); printLock.current = false; }
      return;
    }
    if (route?.printer || !route) {
      try {
        let result: PrintJob | null;
        if (job?.status === "Failed") {
          result = await rpc<PrintJob>("rms.api.thermal_print.retry", {name: job.name});
        } else if (job) {
          const request = transactionId("print-copy", {name: job.name});
          result = await rpc<PrintJob>("rms.api.thermal_print.print_copy", {name: job.name, request_id: request.id});
          request.completed();
        } else {
          result = await rpc<PrintJob | null>("rms.api.thermal_print.receipt", {order_name: order, invoice_name: invoice, return_name: returnName});
        }
        if (result) {
          setRoute({printer: result.printer, job: result});
          setPreparing(false); printLock.current = false;
          return;
        }
        setRoute({});
      } catch (err) {
        setPrintError(err instanceof Error ? err.message : String(err));
        setPreparing(false); printLock.current = false;
        return;
      }
    }
    if (html) {
      printFrame();
      return;
    }
    try {
      setHTML(
        await rpc<string>("get_pos_invoice_print_html", { order_name: order, invoice_name: invoice })
      );
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : String(err));
      setPreparing(false);
      printLock.current = false;
    }
  }
  return <>
      {printError && (
        <p role="alert" class="order-error">
          {printError}
        </p>
      )}
      {html && (
        <iframe
          class="retail-print-frame"
          ref={frame}
          title={invoice}
          sandbox="allow-same-origin allow-modals"
          srcDoc={html}
          onLoad={printFrame}
        />
      )}
      {localJob && <div role="status"><strong>{jobLabel(localJob.status)} · {localJob.printer}</strong>
        {localJob.error && <div>{localJob.error}</div>}
      </div>}
      {job && <div role="status" aria-live="polite">
        <strong>{jobLabel(job.status)} · {job.printer}</strong>
        {job.status === "Queued" && <div>{t("Jobs ahead", "المهام السابقة")} · {job.ahead}</div>}
        {job.error && <div>{job.error}</div>}
        {job.next_attempt && <div>{t("Next attempt", "المحاولة التالية")} · {job.next_attempt}</div>}
      </div>}
      <div class="receipt-actions">
        {printable && (local ? !!slip : !!route && (!returnName || route.printer)) && (
          <button class="button secondary" disabled={preparing || [job?.status, localJob?.status].some(status => status === "Queued" || status === "Printing")} onClick={() => void print()}>
            <Icon name="printer" />
            {(localJob || job)?.status === "Failed" ? t("Retry", "إعادة المحاولة") : localJob || job ? t("Print copy", "طباعة نسخة") : t("Print receipt", "طباعة الإيصال")}
          </button>
        )}
        {children}
      </div>
  </>;
}
