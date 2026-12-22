import type { ComponentChildren } from "preact";
import { useContext, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "./Icon";
import { ShortcutContext, shortcutKey } from "./shortcuts";

export interface PaymentMethod {
  mode_of_payment: string;
  default?: boolean | number;
  type?: string;
}
export interface TenderAmount {
  mode_of_payment: string;
  amount: number;
}
type SplitRow = { id: number; method: string; amount: string };
type Translate = (en: string, ar: string) => string;
const keypad = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"];
// Notes the customer is likely to hand over, rounded up from the amount due.
const noteSteps = [500, 1000, 5000, 10000, 20000, 50000, 100000];

const money = new Intl.NumberFormat("en-EG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const display = (cents: number) => money.format(cents / 100);
const inputValue = (cents: number) => (cents / 100).toFixed(2);

export function parseTenderCents(raw: string): number | undefined {
  const text = raw
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
    .replace(/٫/g, ".");
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return;
  const [integer, decimal = ""] = text.split(".");
  const cents = Number(integer || "0") * 100 + Number(decimal.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

export function TenderEditor({
  methods,
  due,
  currency,
  customer,
  subtitle,
  extra,
  children,
  disabled,
  busy,
  error,
  t,
  onPay,
  allowCredit,
}: {
  methods: PaymentMethod[];
  due: number;
  currency: string;
  customer: string;
  subtitle: string;
  extra?: ComponentChildren;
  children?: ComponentChildren;
  disabled: boolean;
  busy: boolean;
  error: string;
  t: Translate;
  allowCredit?: boolean;
  onPay: (amounts: TenderAmount[], onAccount?: boolean) => void;
}) {
  const [credit, setCredit] = useState(false);
  const cents = Math.round(due * 100);
  const defaultMethod = (methods.find((m) => m.default) || methods[0])?.mode_of_payment || "";
  const first = methods.find((m) => m.type === "Cash")?.mode_of_payment || defaultMethod;
  const second = methods.find((m) => m.mode_of_payment !== first)?.mode_of_payment || first;
  const [single, setSingle] = useState(defaultMethod);
  const [isSplit, setSplit] = useState(false);
  const [cash, setCash] = useState(inputValue(cents));
  const [rows, setRows] = useState<SplitRow[]>(() => [
    { id: 1, method: first, amount: inputValue(Math.floor(cents / 2)) },
    { id: 2, method: second, amount: inputValue(cents - Math.floor(cents / 2)) },
  ]);
  const previousDue = useRef(cents);
  useLayoutEffect(() => {
    if (previousDue.current === cents) return;
    previousDue.current = cents;
    typed.current = false;
    setCash(inputValue(cents));
    setRows([
      { id: 1, method: first, amount: inputValue(Math.floor(cents / 2)) },
      { id: 2, method: second, amount: inputValue(cents - Math.floor(cents / 2)) },
    ]);
    if (!cents) {
      setCredit(false);
      setSplit(false);
    }
  }, [cents, first, second]);
  const shortcuts = useContext(ShortcutContext);
  // Touch registers type on the built-in keypad, so keep the system keyboard closed.
  const [keyboard] = useState<"none" | "decimal">(() => matchMedia("(hover: none) and (pointer: coarse)").matches ? "none" : "decimal");
  const [splitRow, setSplitRow] = useState(1);
  // The first key replaces the suggested amount. Later keys extend it.
  const typed = useRef(false);
  const target = rows.find((row) => row.id === splitRow) || rows[0];
  function pressKey(key: string) {
    const current = typed.current ? (isSplit ? target.amount : cash) : "";
    let next = key === "⌫" ? current.slice(0, -1) : key === "." && current.includes(".") ? current : current + key;
    if (/\.\d{3,}$/.test(next)) next = current;
    typed.current = true;
    if (isSplit) patch(target.id, { amount: next });
    else setCash(next);
  }
  const nextId = useRef(3);
  const input = useRef<HTMLInputElement>(null);
  const inputs = useRef<Record<number, HTMLInputElement | null>>({});
  const focusAdded = useRef<number>();
  const isCash = (name: string) => methods.some((m) => m.mode_of_payment === name && m.type === "Cash");
  const icon = (name: string) =>
    isCash(name)
      ? "banknote"
      : methods.find((m) => m.mode_of_payment === name)?.type === "Bank"
        ? "creditcard"
        : "wallet";
  const label = (name: string) =>
    name === "Cash" ? t("Cash", "نقدي") : name === "Card" ? t("Card", "بطاقة") : name;
  const received = isSplit
    ? rows
    : [{ id: 0, method: single, amount: isCash(single) || credit ? cash : inputValue(cents) }];
  const invalidAmount = t(
    "Enter a valid amount with up to two decimals.",
    "أدخل مبلغًا صحيحًا بحد أقصى منزلتين عشريتين."
  );
  const errors = received.map((row) => {
    const value = parseTenderCents(row.amount);
    if (value === undefined) return invalidAmount;
    if (isSplit && !value)
      return t("Each split payment must be greater than zero.", "يجب أن تكون قيمة كل دفعة أكبر من صفر.");
    return "";
  });
  const amounts = received.map((row) => parseTenderCents(row.amount) ?? 0);
  const sum = amounts.reduce((total, n) => total + n, 0);
  const noncash = received.reduce((total, row, i) => total + (isCash(row.method) ? 0 : amounts[i]), 0);
  const remaining = Math.max(0, cents - sum);
  const change = noncash > cents ? 0 : Math.max(0, sum - cents);
  let validation = errors.find(Boolean) || "";
  if (!Number.isSafeInteger(sum) || !Number.isSafeInteger(cents) || cents < 0)
    validation = t("Check the payment amounts.", "راجع قيم الدفعات.");
  else if (noncash > cents)
    validation = t(
      "Non-cash payments cannot exceed the invoice total. Reduce a payment amount.",
      "مجموع الدفعات غير النقدية أكبر من الفاتورة. قلّل المبلغ."
    );
  else if (!validation && remaining > 0 && !credit)
    validation = t(
      "The full invoice amount must be covered before confirming.",
      "أكمل المبلغ المتبقي قبل تأكيد الدفع."
    );
  if (credit && !remaining)
    validation = t(
      "Enter an amount below the invoice total.",
      "أدخل مبلغًا أقل من إجمالي الفاتورة."
    );
  if (!methods.length)
    validation = t("Configure a payment method for this cashier.", "أضف طريقة دفع للكاشير.");
  function patch(id: number, changes: Partial<SplitRow>) {
    setRows((previous) => previous.map((row) => (row.id === id ? { ...row, ...changes } : row)));
  }
  useLayoutEffect(() => {
    typed.current = false;
    const element = isSplit ? inputs.current[rows[0].id] : input.current;
    element?.focus();
    element?.select();
  }, [single, isSplit]);
  useLayoutEffect(() => {
    // Checkout opens while the quote is still settling, when the field is disabled and cannot take focus.
    if (busy || (document.activeElement && document.activeElement !== document.body)) return;
    const element = isSplit ? inputs.current[target.id] : input.current;
    element?.focus();
    element?.select();
  }, [busy]);
  useLayoutEffect(() => {
    if (focusAdded.current !== undefined) inputs.current[focusAdded.current]?.focus();
    focusAdded.current = undefined;
  }, [rows.length]);
  const valid = !disabled && !busy && !validation;
  function submit() {
    if (!valid) return;
    // ERPNext permits a method once per invoice. Preserve every entered cent when combining card swipes.
    const totals = new Map<string, number>();
    received.forEach((row, i) => totals.set(row.method, (totals.get(row.method) || 0) + amounts[i]));
    onPay(
      Array.from(totals, ([mode_of_payment, value]) => ({
        mode_of_payment,
        amount: value / 100,
      })).filter((row) => row.amount > 0),
      credit
    );
  }
  const pad = (
    <div class="checkout-keypad" role="group" aria-label={t("Amount keypad", "لوحة أرقام المبلغ")}>
      {keypad.map((key) => (
        <button key={key} type="button" tabIndex={-1} disabled={busy} onPointerDown={(e) => e.preventDefault()}
          aria-label={key === "⌫" ? t("Delete last digit", "حذف آخر رقم") : key} onClick={() => pressKey(key)}>{key}</button>
      ))}
    </div>
  );
  return (
    <form
      class="checkout-form"
      noValidate
      onKeyDown={(e) => {
        if (e.repeat || shortcutKey(e) !== shortcuts.pay) return;
        e.preventDefault();
        submit();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div class="checkout-form-body">
        <div class="checkout-due">
          <div>
            <span>{t("Total due", "المبلغ المطلوب")}</span>
            <strong dir="ltr">
              {display(cents)} <small>{currency}</small>
            </strong>
            {extra}
          </div>
          <div class="checkout-customer">
            <Icon name="user" size={16} />
            <span>
              {customer}
              <small>{subtitle}</small>
            </span>
          </div>
        </div>
        <div
          class="checkout-method-switch"
          style={{ gridTemplateColumns: `repeat(${Math.min(4, methods.length + 1)},minmax(0,1fr))` }}
          role="group"
          aria-label={t("Payment method", "طريقة الدفع")}
        >
          {methods.map((m) => (
            <button
              key={m.mode_of_payment}
              type="button"
              disabled={busy}
              aria-pressed={!isSplit && single === m.mode_of_payment}
              class={!isSplit && m.mode_of_payment === single ? "is-selected" : ""}
              onClick={() => {
                setSplit(false);
                setSingle(m.mode_of_payment);
              }}
            >
              <Icon name={icon(m.mode_of_payment)} size={17} />
              <span>{label(m.mode_of_payment)}</span>
            </button>
          ))}
          {methods.length > 0 && (
            <button
              type="button"
              class={isSplit ? "is-selected" : ""}
              disabled={busy || cents < 2}
              aria-pressed={isSplit}
              onClick={() => setSplit(true)}
            >
              <Icon name="sliders" size={17} />
              <span>{t("Split", "دفع مقسّم")}</span>
            </button>
          )}
        </div>
        {allowCredit && cents > 0 && (
          <div class="order-fields order-guest-label">
            <label class="order-choice">
              <input
                type="checkbox"
                checked={credit}
                disabled={busy}
                onChange={(e) => setCredit(e.currentTarget.checked)}
              />
              {t("Leave a balance on account", "ترك رصيد آجل على العميل")}
            </label>
          </div>
        )}
        {isSplit ? (
          <div class="checkout-split-editor">
            <div class="checkout-split-heading">
              <span>{t("Payment breakdown", "تقسيم الدفع")}</span>
              <small>
                {rows.length}/6 {t("payments", "دفعات")}
              </small>
            </div>
            <div class="checkout-tender-head" aria-hidden="true">
              <span>{t("Method", "الطريقة")}</span>
              <span>{t("Amount received", "المبلغ المستلم")}</span>
              <span />
              <span />
            </div>
            <div class="checkout-tender-list">
              {rows.map((row, i) => {
                const rest = Math.max(0, cents - (sum - amounts[i]));
                const line = t("Payment", "الدفعة") + " " + (i + 1);
                return (
                  <div key={row.id} class={`checkout-tender ${errors[i] ? "has-error" : ""}`}>
                    <div class="checkout-tender-controls">
                      <div class="checkout-tender-method">
                        <Icon name={icon(row.method)} size={15} />
                        <select
                          aria-label={line + " " + t("method", "طريقة")}
                          value={row.method}
                          disabled={busy}
                          onChange={(e) => patch(row.id, { method: e.currentTarget.value })}
                        >
                          {methods.map((m) => (
                            <option key={m.mode_of_payment} value={m.mode_of_payment}>
                              {label(m.mode_of_payment)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div class="checkout-tender-money">
                        <input
                          ref={(el) => {
                            inputs.current[row.id] = el;
                          }}
                          type="text"
                          inputMode={keyboard}
                          autoComplete="off"
                          dir="ltr"
                          placeholder="0.00"
                          value={row.amount}
                          aria-invalid={!!errors[i]}
                          aria-describedby={errors[i] ? `tender-error-${row.id}` : undefined}
                          aria-label={line + " " + t("amount", "المبلغ")}
                          disabled={busy}
                          onFocus={() => {
                            if (splitRow !== row.id) typed.current = false;
                            setSplitRow(row.id);
                          }}
                          onInput={(e) => {
                            typed.current = true;
                            patch(row.id, { amount: e.currentTarget.value });
                          }}
                        />
                        <span>{currency}</span>
                      </div>
                      <button
                        class="checkout-fill-remaining"
                        type="button"
                        disabled={busy || !rest}
                        title={t("Fill remaining amount", "تعبئة المبلغ المتبقي")}
                        aria-label={
                          t("Fill remaining for payment", "تعبئة المتبقي للدفعة") + " " + (i + 1)
                        }
                        onClick={() => patch(row.id, { amount: inputValue(rest) })}
                      >
                        {t("Rest", "الباقي")}
                      </button>
                      <button
                        type="button"
                        class="checkout-remove-tender"
                        disabled={busy || rows.length <= 2}
                        aria-label={t("Remove payment", "حذف الدفعة") + " " + (i + 1)}
                        onClick={() => setRows(rows.filter((r) => r.id !== row.id))}
                      >
                        <Icon name="x" size={15} />
                      </button>
                    </div>
                    {errors[i] && (
                      <small class="checkout-row-error" id={`tender-error-${row.id}`}>
                        {errors[i]}
                      </small>
                    )}
                  </div>
                );
              })}
            </div>
            <button
              class="checkout-add-tender"
              type="button"
              disabled={busy || rows.length >= 6}
              onClick={() => {
                const id = nextId.current++;
                focusAdded.current = id;
                setRows([...rows, { id, method: second, amount: "" }]);
              }}
            >
              <Icon name="plus" size={15} />
              {t("Add payment", "إضافة دفعة")}
            </button>
            {pad}
            <p class="checkout-split-help">
              <Icon name="banknote" size={14} />
              {t(
                "Any change is returned in cash. Non-cash amounts cannot exceed the total.",
                "أي باقي يُرد نقدًا. مجموع الدفعات غير النقدية لا يتجاوز الإجمالي."
              )}
            </p>
          </div>
        ) : isCash(single) || credit ? (
          <div class="checkout-cash-entry">
            <label class="checkout-field-label" for="retail-cash">
              {isCash(single)
                ? t("Cash received", "النقدية المستلمة")
                : t("Amount received", "المبلغ المستلم")}
            </label>
            <div class={`checkout-cash-input ${errors[0] ? "has-error" : ""}`}>
              <input
                ref={input}
                id="retail-cash"
                data-autofocus
                type="text"
                inputMode={keyboard}
                autoComplete="off"
                dir="ltr"
                aria-invalid={!!errors[0]}
                aria-describedby="retail-validation"
                value={cash}
                disabled={busy}
                onInput={(e) => {
                  typed.current = true;
                  setCash(e.currentTarget.value);
                }}
              />
              <span>{currency}</span>
            </div>
            <div class="checkout-quick-amounts">
              {[...new Set([cents, ...noteSteps.map((n) => Math.ceil(cents / n) * n)])]
                .filter(Number.isSafeInteger)
                .slice(0, 5)
                .map((amount, i) => (
                  <button
                    key={amount}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      typed.current = false;
                      setCash(inputValue(amount));
                    }}
                  >
                    {i ? (amount % 100 ? display(amount) : (amount / 100).toLocaleString("en-EG")) : t("Exact", "بالضبط")}
                  </button>
                ))}
            </div>
            {pad}
          </div>
        ) : (
          single && (
            <div class="checkout-method-note">
              <Icon name={icon(single)} size={25} />
              <div>
                <strong>
                  {label(single)} · {display(cents)} {currency}
                </strong>
                <p>{t("Confirm after the payment has been received.", "أكّد بعد استلام الدفعة.")}</p>
              </div>
            </div>
          )
        )}
        <div class="checkout-settlement" aria-live="polite" aria-atomic="true">
          <div>
            <span>{t("Received", "المستلم")}</span>
            <strong dir="ltr">{display(sum)}</strong>
          </div>
          <div class={remaining ? "is-outstanding" : ""}>
            <span>{t("Remaining", "المتبقي")}</span>
            <strong dir="ltr">{display(remaining)}</strong>
          </div>
          <div class={change ? "has-change" : ""}>
            <span>{t("Change · cash", "الباقي · نقدًا")}</span>
            <strong dir="ltr">{display(change)}</strong>
          </div>
        </div>
        {children}
        <div
          id="retail-validation"
          class={`checkout-validation ${error || validation ? "has-error" : ""}`}
          role={error || validation ? "alert" : "status"}
        >
          {error ||
            validation ||
            (disabled
              ? t("Review the discount before confirming.", "راجع الخصم قبل تأكيد الدفع.")
              : credit
                ? t("The remaining balance will be posted to the customer’s account.", "سيُسجّل الرصيد المتبقي على حساب العميل.")
                : t("Fully covered. Ready to confirm.", "المبلغ مكتمل. جاهز للتأكيد."))}
        </div>
      </div>
      <div class="checkout-confirm-area">
        <button type="submit" class="checkout-confirm" disabled={!valid}>
          <Icon name="check" size={19} />
          <span>{busy ? t("Saving…", "جارٍ الحفظ…") : t("Confirm payment", "تأكيد الدفع")}</span>
          <strong dir="ltr">
            {display(credit ? sum : cents)} {currency}
          </strong>
          <kbd aria-hidden="true">{shortcuts.pay}</kbd>
        </button>
      </div>
    </form>
  );
}
