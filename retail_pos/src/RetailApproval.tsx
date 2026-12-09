import { useEffect, useRef, useState } from "preact/hooks";
import { Icon, type IconName } from "./Icon";
import "./retail-approval.css";
import { OrderModal } from "./OrderDialogs";
import { errorText, type Translate } from "./SecondaryShared";

type Method = "Barcode" | "Password" | "OTP";
export type Proof = {operation_hash: string; approver: string; method: Method; pwd?: string; send?: boolean; resend?: boolean};
export type Delivery = {delivered_to: string; resend_after_seconds: number};
export type Prompt = {
  requires_manager_authorization: true;
  approvers: {user: string; full_name: string; methods: Method[]}[];
  operation_hash: string;
  amount: number;
  currency: string;
};
export type ApprovalStep = {
  prompt: Prompt;
  title: string;
  submit: (proof: Proof) => Promise<Delivery | void>;
};

const methodOrder: Method[] = ["OTP", "Barcode", "Password"];
const methodIcon: Record<Method, IconName> = {OTP: "locked", Barcode: "barcode", Password: "locked"};

function initials(name: string) {
  return name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join("").toLocaleUpperCase();
}

function otpDigits(value: string) {
  return value.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) - (c >= "۰" ? 0x6f0 : 0x660)))
    .replace(/\D/g, "").slice(0, 6);
}

export function RetailApproval({step, close, t}: {step: ApprovalStep; close: () => void; t: Translate}) {
  const [user, selectUser] = useState("");
  const [method, selectMethod] = useState<Method>("OTP");
  const [secret, setSecret] = useState("");
  const [resendTimes, setResendTimes] = useState<Record<string, number>>({});
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const previousRow = useRef<HTMLButtonElement | null>(null);
  const authorizer = step.prompt.approvers.find(row => row.user === user);
  const sent = Object.hasOwn(resendTimes, user);
  const seconds = Math.max(0, Math.ceil(((resendTimes[user] || 0) - now) / 1000));
  const labels = {Barcode: t("Access card", "كارت الاعتماد"), Password: t("Password", "الباسورد"), OTP: t("OTP", "رمز OTP")};
  const titles = {Barcode: t("Scan the access card", "امسح كارت الاعتماد"),
    Password: t("Enter the password", "أدخل باسورد الاعتماد"), OTP: t("Verification code", "رمز التحقق")};
  const instructions = {Barcode: t("Scan the selected authorizer’s card with the barcode reader.", "امسح كارت المفوّض المختار بقارئ الباركود."),
    Password: t("Ask the authorizer to enter their POS approval password.", "اطلب من المفوّض إدخال باسورد الاعتماد الخاص به."),
    OTP: sent ? t("Enter the six digits sent to the authorizer’s Frappe notifications.", "أدخل الأرقام الستة اللي وصلت للمفوّض في إشعارات Frappe.")
      : t("Send a six-digit code to the authorizer’s Frappe notifications.", "ابعت رمز من ستة أرقام للمفوّض في إشعارات Frappe.")};
  useEffect(() => {
    if (authorizer) (method === "OTP" && !sent ? sendButton.current : input.current)?.focus();
    else previousRow.current?.focus();
  }, [user, method, sent]);
  useEffect(() => {
    if (!seconds) return;
    const timer = window.setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [seconds, user]);

  function resetEntry() {
    setSecret(""); setError("");
  }
  async function submit(send = false) {
    if (lock.current || !authorizer || (send ? seconds > 0 : !secret || (method === "OTP" && (!sent || secret.length !== 6)))) return;
    lock.current = true;
    setBusy(true); setError("");
    try {
      const result = await step.submit({operation_hash: step.prompt.operation_hash, approver: user, method,
        ...(send ? {send, resend: sent} : {pwd: secret})});
      if (result) {
        const time = Date.now();
        setNow(time);
        setResendTimes(old => ({...old, [user]: time + result.resend_after_seconds * 1000}));
      }
    } catch (e) { setError(errorText(e)); }
    finally { setSecret(""); setBusy(false); lock.current = false; }
  }

  return <OrderModal title={step.title} className="retail-approval" busy={busy} onClose={close}
    subtitle={step.prompt.amount.toLocaleString(undefined, {minimumFractionDigits: 2}) + " " + step.prompt.currency}>
    <div class="approval-body">
      <ol class="approval-progress" aria-label={t("Approval progress", "خطوات الاعتماد")}>
        <li aria-current={!authorizer ? "step" : undefined} class={authorizer ? "done" : ""}>
          <span>{authorizer ? <Icon name="check" size={14}/> : "1"}</span>{t("Authorizer", "المفوّض")}
        </li>
        <li aria-current={authorizer ? "step" : undefined}><span>2</span>{t("Verification", "التحقق")}</li>
      </ol>
      {!authorizer ? <>
        <h3>{t("Choose an authorizer", "اختَر المفوّض")}</h3>
        <p class="approval-hint">{step.prompt.approvers.length
          ? t("Select who will approve this operation.", "اختَر الشخص اللي هيعتمد العملية دي.")
          : t("No authorizer is available for this store.", "مفيش مفوّض متاح في الفرع ده.")}</p>
        <div class="approval-people">
          {step.prompt.approvers.map(row => <button key={row.user} type="button"
            ref={el => {if (el && el.dataset.user === previousRow.current?.dataset.user) previousRow.current = el;}}
            data-user={row.user} onClick={event => {
              previousRow.current = event.currentTarget;
              selectMethod(methodOrder.find(m => row.methods.includes(m)) || "OTP");
              resetEntry(); selectUser(row.user);
            }}>
            <span class="approval-avatar" aria-hidden="true">{initials(row.full_name || row.user)}</span>
            <span class="approval-name"><strong dir="auto">{row.full_name || row.user}</strong>
              {row.user !== row.full_name && <small dir="auto">{row.user}</small>}</span>
            <Icon name="chevronRight" size={18}/>
          </button>)}
        </div>
      </> : <>
        <div class="approval-selected">
          <span class="approval-avatar" aria-hidden="true">{initials(authorizer.full_name || user)}</span>
          <strong dir="auto">{authorizer.full_name || user}</strong>
          <button type="button" disabled={busy} onClick={() => {resetEntry(); selectUser("");}}>
            {t("Change", "تغيير المفوّض")}
          </button>
        </div>
        <div class="approval-methods" role="group" aria-label={t("Approval method", "طريقة الاعتماد")}>
          {methodOrder.filter(m => authorizer.methods.includes(m)).map(m =>
            <button type="button" key={m} aria-pressed={m === method} disabled={busy}
              onClick={() => {if (method !== m) {resetEntry(); selectMethod(m);}}}>{labels[m]}</button>)}
        </div>
        <form class="approval-entry" onSubmit={e => {e.preventDefault(); void submit(method === "OTP" && !sent);}}>
          <h3>{titles[method]}</h3>
          <p class="approval-hint" role="status">{instructions[method]}</p>
          {method === "OTP" ? <div class="approval-code" dir="ltr">
            <div class="approval-cells" aria-hidden="true">{Array.from({length: 6}, (_, i) =>
              <span key={i} class={i === Math.min(secret.length, 5) ? "cursor" : ""}>{secret[i] || ""}</span>)}</div>
            <input aria-label={t("Six-digit code", "الرمز المكوّن من ٦ أرقام")} ref={input} disabled={!sent || busy}
              type="text" inputMode="numeric" autoComplete="one-time-code" value={secret}
              onInput={e => {const value = otpDigits(e.currentTarget.value); e.currentTarget.value = value; setSecret(value);}}/>
          </div> : <label class="approval-credential"><Icon name={methodIcon[method]}/>
            <input key={method} ref={input} type="password" required disabled={busy} maxLength={256} autoComplete="off"
              aria-label={method === "Barcode" ? t("Scan approval card", "مسح كارت الاعتماد") : t("Approval password", "باسورد الاعتماد")}
              placeholder={method === "Barcode" ? t("Ready to scan", "جاهز للمسح") : t("Approval password", "باسورد الاعتماد")}
              value={secret} onInput={e => setSecret(e.currentTarget.value)}/>
          </label>}
          {error && <p class="approval-error" role="alert">{error}</p>}
          {method === "OTP" && !sent ? <button ref={sendButton} class="approval-submit" disabled={busy}>
            {t("Send code", "إرسال الرمز")}</button> :
            <button class="approval-submit" disabled={busy || !secret || (method === "OTP" && secret.length !== 6)}>
              {t("Verify approval", "تأكيد الاعتماد")}<Icon name="check" size={18}/></button>}
          {method === "OTP" && sent && <button class="approval-resend" type="button"
            disabled={busy || seconds > 0} onClick={() => void submit(true)}>
            {t("Resend code", "إعادة إرسال الرمز")}{seconds > 0 && " · " + seconds}</button>}
        </form>
      </>}
    </div>
  </OrderModal>;
}
