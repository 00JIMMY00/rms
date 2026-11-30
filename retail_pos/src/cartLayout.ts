import type { Preferences } from "./Shell";

export type Pin = "start" | "end" | null;
export type Preset = "retail" | "minimal" | "inventory";
export type CustomType = "text" | "number";
export interface Column {
  id: string;
  en: string;
  ar: string;
  width: number;
  min: number;
  max: number;
  align: "start" | "center" | "end";
  pin: Pin;
  visible: boolean;
  type?: CustomType;
}
export interface CartLayout {
  preset: Preset | "custom";
  locked: boolean;
  columns: Column[];
}
export interface SavedView {
  name: string;
  layout: CartLayout;
  rowHeight: number;
}
const definitions: [string, string, string, number, number, number, Column["align"]][] = [
  ["line", "#", "#", 38, 28, 64, "center"],
  ["item", "Item", "الصنف", 220, 140, 480, "start"],
  ["code", "Item code", "كود الصنف", 104, 80, 220, "start"],
  ["barcode", "Barcode", "الباركود", 140, 100, 240, "start"],
  ["quantity", "Quantity", "الكمية", 104, 88, 160, "center"],
  ["unit", "Unit", "الوحدة", 76, 56, 160, "start"],
  ["price", "Unit price", "سعر الوحدة", 92, 76, 180, "end"],
  ["discount", "Discount %", "الخصم ٪", 80, 70, 140, "end"],
  ["savings", "Savings", "قيمة الخصم", 100, 80, 180, "end"],
  ["total", "Total", "الإجمالي", 104, 84, 200, "end"],
  ["stock", "Stock", "المخزون", 84, 64, 140, "end"],
  ["category", "Category", "القسم", 128, 96, 260, "start"],
];
const presets: Record<Preset, string[]> = {
  retail: ["line", "item", "barcode", "quantity", "price", "total"],
  minimal: ["item", "quantity", "price", "total"],
  inventory: ["item", "code", "quantity", "stock", "price", "total"],
};
export function presetLayout(preset: Preset, previous?: CartLayout): CartLayout {
  const ids = presets[preset];
  const columns = definitions.map(
    ([id, en, ar, width, min, max, align]): Column => ({
      id,
      en,
      ar,
      width,
      min,
      max,
      align,
      pin: null,
      visible: ids.includes(id),
    })
  );
  return {
    preset,
    locked: false,
    columns: [
      ...ids.map((id) => columns.find((c) => c.id === id)!),
      ...columns.filter((c) => !c.visible),
      ...(previous?.columns || []).filter((c) => c.type).map((c) => ({ ...c, visible: false })),
    ],
  };
}
function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function readLayout(value: unknown): CartLayout | undefined {
  const raw = asObject(value);
  if (!Array.isArray(raw.columns)) return undefined;
  const preset = raw.preset === "minimal" || raw.preset === "inventory" ? raw.preset : "retail";
  const defaults = presetLayout(preset),
    base = new Map(defaults.columns.map((c) => [c.id, c]));
  const seen = new Set<string>(),
    columns: Column[] = [];
  for (const entry of raw.columns) {
    const row = asObject(entry);
    if (typeof row.id !== "string" || seen.has(row.id)) continue;
    let col = base.get(row.id);
    if (!col) {
      if (
        !/^custom_[a-zA-Z0-9_-]{1,90}$/.test(row.id) ||
        !["text", "number"].includes(String(row.type)) ||
        typeof row.en !== "string" ||
        !row.en.trim()
      )
        continue;
      const type = row.type as CustomType,
        label = row.en.trim().slice(0, 32);
      col = {
        id: row.id,
        en: label,
        ar: label,
        type,
        width: 140,
        min: 72,
        max: 360,
        pin: null,
        visible: false,
        align: type === "number" ? "end" : "start",
      };
    }
    seen.add(col.id);
    columns.push({
      ...col,
      visible: typeof row.visible === "boolean" ? row.visible : col.visible,
      width:
        typeof row.width === "number" && Number.isFinite(row.width)
          ? Math.min(col.max, Math.max(col.min, Math.round(row.width)))
          : col.width,
      pin: row.pin === "start" || row.pin === "end" ? row.pin : null,
    });
  }
  if (!columns.length) return undefined;
  columns.push(
    ...defaults.columns.filter((c) => !seen.has(c.id)).map((c) => ({ ...c, visible: false }))
  );
  if (!columns.some((c) => c.visible)) columns.find((c) => c.id === "item")!.visible = true;
  return { columns, preset: raw.preset === "custom" ? "custom" : preset, locked: raw.locked === true };
}
export function restoreLayoutPreferences(prefs: Preferences): Preferences {
  const cartLayout = readLayout(prefs.cartLayout);
  const savedViews: SavedView[] = [];
  const names = new Set<string>();
  if (Array.isArray(prefs.savedViews))
    for (const raw of prefs.savedViews) {
      const view = asObject(raw),
        layout = readLayout(view.layout);
      if (!layout || typeof view.name !== "string") continue;
      const name = view.name.trim().slice(0, 32),
        key = name.toLocaleLowerCase();
      if (!name || names.has(key)) continue;
      names.add(key);
      savedViews.push({ name, layout, rowHeight: validHeight(view.rowHeight) ?? 32 });
    }
  const result = { ...prefs, cartLayout, savedViews, rowHeight: validHeight(prefs.rowHeight) };
  return cartLayout ? withLayout(result, cartLayout) : result;
}
function validHeight(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(48, Math.max(24, Math.round(value)))
    : undefined;
}
export function layoutFor(p: Preferences) {
  if (p.cartLayout) return p.cartLayout;
  const layout = presetLayout("retail");
  for (const c of layout.columns)
    if (c.id === "barcode" || c.id === "discount") c.visible = p.columns[c.id];
  return layout;
}
export function heightFor(p: Preferences) {
  return Math.min(48, Math.max(24, Math.round(p.rowHeight || (p.density === "comfortable" ? 44 : 32))));
}
export function withLayout(p: Preferences, layout: CartLayout): Preferences {
  return {
    ...p,
    cartLayout: layout,
    columns: {
      barcode: layout.columns.some((c) => c.id === "barcode" && c.visible),
      discount: layout.columns.some((c) => c.id === "discount" && c.visible),
    },
  };
}
export function ordered(layout: CartLayout): Column[] {
  return (["start", null, "end"] as const).flatMap((pin) => layout.columns.filter((c) => c.pin === pin));
}
export function patchColumn(
  layout: CartLayout,
  id: string,
  changes: Partial<Pick<Column, "width" | "pin" | "visible">>
): CartLayout {
  if (
    layout.locked ||
    (changes.visible === false && layout.columns.filter((c) => c.visible).length === 1)
  )
    return layout;
  return {
    ...layout,
    preset: "custom",
    columns: layout.columns.map((c) =>
      c.id !== id
        ? c
        : {
            ...c,
            ...changes,
            width:
              changes.width == null || !Number.isFinite(changes.width)
                ? c.width
                : Math.max(c.min, Math.min(c.max, Math.round(changes.width))),
          }
    ),
  };
}
export function reorder(layout: CartLayout, from: string, to: string): CartLayout {
  const columns = layout.columns.slice(),
    start = columns.findIndex((c) => c.id === from),
    end = columns.findIndex((c) => c.id === to);
  if (layout.locked || start < 0 || end < 0 || start === end || columns[start].pin !== columns[end].pin)
    return layout;
  columns.splice(end, 0, columns.splice(start, 1)[0]);
  return { ...layout, preset: "custom", columns };
}
export function customColumn(name: string, type: CustomType): Column {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
  return {
    id: "custom_" + random,
    en: name,
    ar: name,
    type,
    width: 140,
    min: 72,
    max: 360,
    pin: null,
    visible: true,
    align: type === "number" ? "end" : "start",
  };
}
