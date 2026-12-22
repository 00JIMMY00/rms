import type { ComponentChildren, RefObject } from "preact";
import { createPortal } from "preact/compat";
import { Icon, type IconName } from "./Icon";
import "./purchase-history.css";
import "./purchase-invoice.css";
import "./transaction-layout.css";

export type MainAction = { label: string; icon?: IconName; run(): void; disabled?: boolean };

/** Page title and tools. The page's one main action goes to the fixed bar at the bottom of the shell. */
export function TransactionHeading({ title, context, icon, children, id, heading, action }: {
  action?: MainAction;
  title: string; context: string; icon: IconName; children?: ComponentChildren;
  id?: string; heading?: RefObject<HTMLHeadingElement>;
}) {
  const bar = document.getElementById("main-action");
  const main = action && <button type="button" class="button primary" disabled={action.disabled} onClick={action.run}>
    <Icon name={action.icon || "plus"} size={18} />{action.label}
  </button>;
  return <header class="pi-heading">
    <div class="pi-title">
      <div class="pi-heading-icon"><Icon name={icon} size={22} /></div>
      <div><h1 id={id} ref={heading} tabIndex={-1}>{title}</h1><small dir="auto">{context}</small></div>
    </div>
    <div class="rh-heading-actions">{children}{!bar && main}</div>
    {bar && main && createPortal(main, bar)}
  </header>;
}

export function HistorySearch({ label, placeholder, value, change }: {
  label: string; placeholder: string; value: string; change: (value: string) => void;
}) {
  return <label class="rh-filter rh-search">{label}
    <span class="transaction-search"><Icon name="search" size={16} />
      <input type="search" value={value} placeholder={placeholder} onInput={e => change(e.currentTarget.value)} />
    </span>
  </label>;
}

export function RecordValue({ label, value }: { label: string; value?: string }) {
  return <dl class="transaction-value"><dt>{label}</dt><dd><bdi>{value || "—"}</bdi></dd></dl>;
}

export function TransactionFooter({ children, className = "" }: { children: ComponentChildren; className?: string }) {
  return <footer class={"transaction-footer " + className}>{children}</footer>;
}
