import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type IconName } from "../Icon";

const gap = 6;
const edge = 8;

/** A button that opens an anchored menu. The panel is fixed, so scrolling panels never clip it. */
export function Menu({ label, title, className, disabled, trigger, width = 280, children }: {
  label: string;
  title?: string;
  className?: string;
  disabled?: boolean;
  trigger: ComponentChildren;
  width?: number;
  children(close: () => void): ComponentChildren;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  function close(restore = true) {
    setOpen(false);
    if (restore) button.current?.focus();
  }
  useLayoutEffect(() => {
    const anchor = button.current, menu = panel.current;
    if (!open || !anchor || !menu) return;
    const box = anchor.getBoundingClientRect();
    const rtl = document.documentElement.dir === "rtl";
    const start = rtl ? box.right - menu.offsetWidth : box.left;
    menu.style.left = Math.max(edge, Math.min(innerWidth - menu.offsetWidth - edge, start)) + "px";
    const below = innerHeight - box.bottom - gap - edge;
    const above = box.top - gap - edge;
    const upward = menu.offsetHeight > below && above > below;
    menu.style.maxHeight = Math.max(120, upward ? above : below) + "px";
    menu.style.top = upward
      ? Math.max(edge, box.top - gap - Math.min(menu.offsetHeight, above)) + "px"
      : box.bottom + gap + "px";
    menu.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const dismiss = () => setOpen(false);
    function outside(event: Event) {
      const target = event.target as Node;
      if (!menu!.contains(target) && !anchor!.contains(target)) dismiss();
    }
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);
  function navigate(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab") { setOpen(false); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") || []);
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }
  return <>
    <button type="button" ref={button} class={className} disabled={disabled} title={title || label} aria-label={label}
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{trigger}</button>
    {open && <div class="rx-menu" role="menu" aria-label={label} ref={panel} style={{ width }} onKeyDown={navigate}>
      {children(close)}
    </div>}
  </>;
}

export function MenuItem({ icon, label, detail, hint, danger, disabled, current, onSelect }: {
  icon: IconName;
  label: string;
  detail?: ComponentChildren;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  current?: boolean;
  onSelect(): void;
}) {
  return <button type="button" role="menuitem" disabled={disabled} aria-current={current || undefined}
    class={"rx-menu-item" + (danger ? " is-danger" : "")} onClick={onSelect}>
    <Icon name={icon} size={18} />
    <span><b dir="auto">{label}</b>{detail != null && <small dir="auto">{detail}</small>}</span>
    {hint && <kbd>{hint}</kbd>}
  </button>;
}
