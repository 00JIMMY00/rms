import { useEffect, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import { translate, type Lang } from "./register";

export function useCustomerDisplay() {
  const [display, setDisplay] = useState<Window | null>(null);
  useEffect(() => {
    if (!display) return;
    const close = () => {
      if (!display.closed) display.close();
    };
    const reset = () => setDisplay(null);
    window.addEventListener("pagehide", close);
    display.addEventListener("pagehide", reset);
    return () => {
      window.removeEventListener("pagehide", close);
      display.removeEventListener("pagehide", reset);
      close();
    };
  }, [display]);
  return {
    display,
    openDisplay() {
      if (display && !display.closed) {
        display.focus();
        return true;
      }
      const child = window.open("", "_blank", "popup,width=860,height=720");
      if (!child) return false;
      child.opener = null;
      child.document.documentElement.dir = document.documentElement.dir;
      child.document.documentElement.lang = document.documentElement.lang;
      child.document.title =
        document.documentElement.lang === "ar"
          ? "شاشة العميل"
          : "Customer display";
      const style = child.document.createElement("style");
      style.textContent =
        "*{box-sizing:border-box}body{margin:0;background:#f3f6f4;color:#173a31;font:clamp(18px,2.5vw,32px) system-ui}main{max-width:1100px;margin:auto;padding:5vw}h1{font-size:1.3em}ul{list-style:none;padding:0}li,footer p{display:flex;justify-content:space-between;gap:1em;padding:.6em 0;border-bottom:1px solid #c8d6cf}small{display:block;font-size:.7em;color:#46665c}footer strong{font-size:1.6em}";
      child.document.head.append(style);
      setDisplay(child);
      return true;
    },
  };
}

export function CustomerDisplay({
  display,
  lang,
  store,
  lines,
  currency,
  discount,
  pending,
  refund,
  tax,
  payable,
}: {
  display: Window | null;
  lang: Lang;
  store: string;
  lines: {
    key: string;
    title: string;
    qty: number;
    price: number;
    uom?: string;
  }[];
  currency: string;
  discount: number;
  pending: boolean;
  refund: boolean;
  tax?: number;
  payable: number;
}) {
  useEffect(() => {
    if (!display || display.closed) return;
    display.document.documentElement.lang = lang;
    display.document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [display, lang]);
  if (!display || display.closed) return null;
  const t = translate(lang),
    fmt = (n: number) =>
      n.toLocaleString(lang, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
  return createPortal(
    <main>
      <h1>{store}</h1>
      {lines.length ? (
        <>
          <ul>
            {lines.map((line) => (
              <li key={line.key}>
                <span>
                  {line.title}
                  <small>
                    {line.qty} {line.uom}{pending ? "" : " × " + fmt(line.price)}
                  </small>
                </span>
                <b>{pending ? "…" : fmt(line.qty * line.price)}</b>
              </li>
            ))}
          </ul>
          {pending ? <p role="status">{t("Updating total…", "جار تحديث الإجمالي…")}</p> : <footer>
            {discount > 0 && (
              <p>
                {t("Discount", "الخصم")}
                <b>{fmt(discount)}</b>
              </p>
            )}
            {tax != null && (
              <p>
                {t("Tax", "الضريبة")}
                <b>{fmt(tax)}</b>
              </p>
            )}
            <p>
              {refund ? t("Refund total", "إجمالي المرتجع") : t("Total", "الإجمالي")}
              <strong>
                {fmt(payable)} {currency}
              </strong>
            </p>
          </footer>}
        </>
      ) : (
        <p>{t("Welcome", "أهلاً بكم")}</p>
      )}
    </main>,
    display.document.body,
  );
}
