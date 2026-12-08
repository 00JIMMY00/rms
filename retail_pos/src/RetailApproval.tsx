import { useEffect, useRef, useState } from "preact/hooks";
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

export function RetailApproval({step, close, t}: {step: ApprovalStep; close: () => void; t: Translate}) {
  const [user, selectUser] = useState("");
  const [method, selectMethod] = useState<Method | "">("");
  const [secret, setSecret] = useState("");
  const [sent, setSent] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const authorizer = step.prompt.approvers.find(row => row.user === user);
  const labels = {Barcode: t("Scan approval card", "مسح كارت الاعتماد"),
    Password: t("Approval password", "باسورد الاعتماد"), OTP: t("Frappe notification code", "رمز في إشعارات Frappe")};
  useEffect(() => { input.current?.focus(); }, [method, sent]);
  useEffect(() => {
    if (!seconds) return;
    const id = window.setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(id);
  }, [seconds]);
  function clear() {
    setError(""); setSecret(""); setSent(false); setSeconds(0);
  }
  async function submit(send = false) {
    if (lock.current || !method || !user) return;
    lock.current = true;
    setBusy(true); setError("");
    try {
      const result = await step.submit({operation_hash: step.prompt.operation_hash, approver: user, method, ...(send ? {send, resend: sent} : {pwd: secret})});
      if (result) { setSent(true); setSeconds(result.resend_after_seconds); }
    } catch (e) { setError(errorText(e)); }
    finally { setSecret(""); setBusy(false); lock.current = false; }
  }
  return <OrderModal title={step.title} busy={busy} onClose={close}>
    <form class="modal-body order-fields" onSubmit={e => {e.preventDefault(); if (secret) void submit();}}>
      <strong>{t("Amount", "المبلغ")} · {step.prompt.amount.toLocaleString(undefined, {minimumFractionDigits: 2})} {step.prompt.currency}</strong>
      {!step.prompt.approvers.length ? <p role="status">{t("No authorizer is available for this store.", "مفيش مفوّض متاح في الفرع ده.")}</p> :
        <label>{t("This action needs approval. Choose a store authorizer.", "العملية دي محتاجة موافقة. اختَر مفوّض من الفرع.")}
          <select class="input" aria-label={t("Store authorizer", "مفوّض الفرع")} required disabled={busy} value={user} onChange={e => {selectUser(e.currentTarget.value); selectMethod(""); clear();}}>
            <option value="">{t("Choose authorizer", "اختَر المفوّض")}</option>
            {step.prompt.approvers.map(r => <option key={r.user} value={r.user}>{r.full_name} · {r.user}</option>)}
          </select>
        </label>}
      {authorizer && <label>{t("Approval method", "طريقة الاعتماد")}
        <select class="input" aria-label={t("Approval method", "طريقة الاعتماد")} required disabled={busy} value={method} onChange={e => {selectMethod(e.currentTarget.value as Method); clear();}}>
          <option value="">{t("Choose method", "اختَر الطريقة")}</option>
          {authorizer.methods.map(m => <option key={m} value={m}>{labels[m]}</option>)}
        </select></label>}
      {method === "OTP" && <>
        <button type="button" class="button secondary" disabled={busy || seconds > 0} onClick={() => void submit(true)}>
          {sent ? t("Resend code", "إعادة إرسال الرمز") : t("Send code", "إرسال الرمز")}{seconds > 0 && ' · ' + seconds}
        </button>
        {sent && <p role="status">{t("Code sent to the selected authorizer’s Frappe notifications.", "تم إرسال الرمز لجرس إشعارات المفوّض المختار.")}</p>}
      </>}
      {method && (method !== "OTP" || sent) && <>
        <label>{method === "OTP" ? t("Six-digit code", "الرمز المكوّن من ٦ أرقام") : labels[method]}
          <input class="input" ref={input} type="password" required disabled={busy} autoComplete={method === "OTP" ? "one-time-code" : "off"}
            inputMode={method === "OTP" ? "numeric" : "text"} maxLength={method === "OTP" ? 6 : 256}
            value={secret} onInput={e => setSecret(e.currentTarget.value)} />
        </label>
        <button class="button primary" disabled={busy || !secret || (method === "OTP" && secret.length !== 6)}>
          {t("Authorize this operation", "اعتماد العملية دي")}
        </button>
      </>}
      {error && <p role="alert">{error}</p>}
    </form>
  </OrderModal>;
}
