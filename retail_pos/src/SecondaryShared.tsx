import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { RegisterRoute } from "./routes";
import { Icon, type IconName } from "./Icon";

export type Translate = (en: string, ar: string) => string;
export type SecondaryProps = {
  page: "invoices" | "sales" | "payments" | "returns" | "expenses" | "reports";
  route: RegisterRoute;
  store: string;
  sessionName?: string | null;
  openSession?: () => void;
  currency: string;
  lang?: "en" | "ar";
  permissions?: Record<string, boolean>;
  startReturn?: () => void;
  returnInvoice?: (name: string) => void;
  onBack?: () => void;
};

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function useResource<T>(load: () => Promise<T>, keys: unknown[]) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    setValue(undefined);
    load()
      .then((result) => {
        if (active) setValue(result);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [...keys, version]);
  return { value, error, reload: () => setVersion((v) => v + 1) };
}

export function Metric({
  icon,
  label,
  value,
  foot,
  featured,
}: {
  icon: IconName;
  label: string;
  value: string;
  foot: string;
  featured?: boolean;
}) {
  return (
    <div class={"secondary-metric" + (featured ? " secondary-metric-featured" : "")}>
      <div class="secondary-metric-top">
        <span>{label}</span>
        <Icon name={icon} size={18} />
      </div>
      <strong dir="auto">{value}</strong>
      <small>{foot}</small>
    </div>
  );
}

export function ActivityDialog({
  title,
  close,
  children,
  busy,
}: {
  title: string;
  close: () => void;
  children: ComponentChildren;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => {
      el.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      class="modal activity-dialog"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div class="modal-heading">
        <h2>{title}</h2>
        <button class="icon-button" disabled={busy} onClick={close} aria-label="Close / إغلاق">
          <Icon name="x" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function Problem({ message, retry, t }: { message: string; retry?: () => void; t: Translate }) {
  return (
    <div class="secondary-form-message is-error" role="alert">
      {message}
      {retry && (
        <button type="button" class="secondary-button" onClick={retry}>
          {t("Retry", "إعادة المحاولة")}
        </button>
      )}
    </div>
  );
}
