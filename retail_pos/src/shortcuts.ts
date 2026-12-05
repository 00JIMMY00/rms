import { createContext } from "preact";

export const checkoutShortcuts = {
  save: "F1", saveAndPrint: "F4", search: "F2", searchAlt: "/", customer: "F3",
  hold: "F8", pay: "F9", payAlt: "Ctrl+Enter", commands: "Ctrl+K",
  layout: "Ctrl+Shift+L", close: "Escape", help: "?",
} as const;

export type CheckoutAction = "save" | "saveAndPrint";
export type ShortcutId = keyof typeof checkoutShortcuts;
export type CheckoutShortcuts = Record<ShortcutId, string>;
export const ShortcutContext = createContext<CheckoutShortcuts>(checkoutShortcuts);
const functionKeys = Array.from({ length: 12 }, (_, index) => `F${index + 1}`);

export function keyChoices(id: ShortcutId) {
  return [...new Set([checkoutShortcuts[id], ...functionKeys, ...functionKeys.map(key => "Shift+" + key)])];
}

export function shortcutKey(event: KeyboardEvent) {
  if (event.altKey || event.isComposing) return "";
  const ctrl = event.ctrlKey || event.metaKey;
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  return (ctrl ? "Ctrl+" : "") + (event.shiftKey && key !== "?" ? "Shift+" : "") + key;
}

export function restoreShortcuts(saved?: Partial<CheckoutShortcuts>): CheckoutShortcuts {
  const keys = { ...checkoutShortcuts, ...saved };
  const ids = Object.keys(checkoutShortcuts) as ShortcutId[];
  return ids.every(id => keyChoices(id).includes(keys[id])) && new Set(ids.map(id => keys[id])).size === ids.length
    ? keys : checkoutShortcuts;
}
