import { rpc } from "./api";

export interface OrderContext {
  store: string;
  brand: string;
  order_type: string;
}

export interface Modifier {
  modifier_group: string;
  modifier_product: string;
  title: string;
  selling_price: number;
  qty: number;
}

interface Choice {
  name: string;
  title: string;
  attribute_value?: string;
  has_options?: boolean;
  price?: number | null;
}

export interface ProductConfig extends Choice {
  uom: string;
  must_be_whole_number: boolean;
  option_attribute?: string;
  price_list?: string;
  item_code?: string;
  warehouse?: string;
  options: Choice[];
  modifier_groups: {
    name: string;
    title: string;
    allow_multiple_selections: boolean;
    min_selections: number;
    max_selections: number;
    options: { name: string; title: string; selling_price: number }[];
  }[];
}

export interface CartLine {
  key: string;
  product: string;
  title: string;
  price: number;
  qty: number;
  notes?: string;
  uom?: string;
  whole?: boolean;
  locked?: boolean;
  option_parent?: string;
  order_item_name?: string;
  itemCode?: string;
  warehouse?: string;
  priceList?: string;
  customFields?: Record<string, string | number>;
  modifiers: Modifier[];
}

export interface Discount {
  type: "Amount" | "Percentage";
  value: number;
  reason: string;
}

export interface GuestCheck {
  name: string;
  guest_name: string;
  status: string;
  grand_total: number;
  discount_value?: number;
  discount_type?: Discount["type"];
  discount_reason?: string;
  pos_invoice?: string;
}

export interface OrderDraft extends OrderContext {
  customer: string;
  client_id?: string;
  lines: CartLine[];
  name?: string;
  modified?: string;
  status?: string;
  cashier_session?: string;
  pos_invoice?: string;
  dining_table?: string;
  dining_area?: string;
  external_reference?: string;
  order_notes?: string;
  subtotal?: number;
  grand_total?: number;
  tax_total?: number;
  discount_amount?: number;
  discount_type?: Discount["type"];
  discount_scope?: string;
  discount_value?: number;
  discount_reason?: string;
  pendingDiscount?: Discount;
  reservation_deposit_balance?: number;
  guest_checks?: GuestCheck[];
}

export function getConfig(product: string, { store, brand, order_type }: OrderContext) {
  return rpc<ProductConfig>("get_product_configuration", { product, store, brand, order_type });
}

function modifierPrice(modifiers: Modifier[]) {
  return modifiers.reduce((sum, row) => sum + Number(row.selling_price) * Number(row.qty), 0);
}

export function makeLine(
  config: ProductConfig,
  root?: string,
  modifiers: Modifier[] = [],
  qty = 1,
  notes = ""
): CartLine {
  if (config.has_options || config.price == null) throw new Error("Choose a priced product option.");
  if (!Number.isFinite(qty) || qty <= 0 || (config.must_be_whole_number && !Number.isInteger(qty))) {
    throw new Error("Enter a valid quantity for this unit.");
  }
  return {
    key: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
    product: config.name,
    title: config.title,
    qty,
    notes,
    option_parent: root,
    whole: config.must_be_whole_number,
    uom: config.uom,
    priceList: config.price_list,
    itemCode: config.item_code,
    warehouse: config.warehouse,
    price: Number(config.price) + modifierPrice(modifiers),
    modifiers,
  };
}

function lineSignature(line: CartLine) {
  const choices = line.modifiers
    .map((row) => JSON.stringify([row.modifier_group, row.modifier_product, row.qty]))
    .sort();
  return JSON.stringify([
    line.product,
    line.option_parent || "",
    line.price,
    line.notes || "",
    choices,
    Object.entries(line.customFields || {}).sort(),
  ]);
}

export function addLine(lines: CartLine[], line: CartLine) {
  const signature = lineSignature(line);
  const index = lines.findIndex((row) => !row.locked && lineSignature(row) === signature);
  if (index < 0) return [...lines, line];
  return lines.map((row, i) =>
    i === index ? { ...row, qty: Number((row.qty + line.qty).toFixed(6)) } : row
  );
}

type OrderItem = {
  name: string;
  selling_product: string;
  title: string;
  selling_price: number;
  warehouse?: string;
  item?: string;
  price_list?: string;
  qty: number;
  cancelled_qty: number;
  notes: string;
  uom: string;
  must_be_whole_number: boolean;
  sent_to_kitchen: number;
  option_parent?: string;
  modifiers: Modifier[];
};
type ServerOrder = Omit<OrderDraft, "lines" | "brand"> & {
  restaurant_brand: string;
  items: OrderItem[];
};

// Register annotations follow a saved line within this browser tab only.
function annotationKey(order: string) {
  return "rms-retail:" + document.getElementById("app")?.dataset.user + ":annotations:" + order;
}

export function saveAnnotations(order: string, lines: CartLine[]) {
  try {
    const entries = lines.filter(
      (line) => line.order_item_name && Object.keys(line.customFields || {}).length
    );
    const key = annotationKey(order);
    if (entries.length)
      sessionStorage.setItem(
        key,
        JSON.stringify(
          Object.fromEntries(entries.map((line) => [line.order_item_name, line.customFields]))
        )
      );
    else sessionStorage.removeItem(key);
  } catch {
    /* Browser storage may be disabled on a shared register. */
  }
}

function loadAnnotations(order: string): Record<string, CartLine["customFields"]> {
  try {
    return JSON.parse(sessionStorage.getItem(annotationKey(order)) || "{}") || {};
  } catch {
    return {};
  }
}

export async function loadOrder(name: string): Promise<OrderDraft> {
  const { items, restaurant_brand, ...order } = await rpc<ServerOrder>("get_order", {
    order_name: name,
  });
  const annotations = loadAnnotations(name);
  const lines = items
    .map((row) => ({
      key: row.name,
      itemCode: row.item,
      warehouse: row.warehouse,
      priceList: row.price_list,
      customFields: annotations[row.name],
      order_item_name: row.name,
      product: row.selling_product,
      title: row.title || row.selling_product,
      qty: Number((Number(row.qty) - Number(row.cancelled_qty || 0)).toFixed(6)),
      notes: row.notes,
      uom: row.uom,
      whole: !!row.must_be_whole_number,
      locked: !!row.sent_to_kitchen,
      option_parent: row.option_parent,
      price: Number(row.selling_price) + modifierPrice(row.modifiers || []),
      modifiers: row.modifiers || [],
    }))
    .filter((line) => line.qty > 0);
  return { ...order, lines, brand: restaurant_brand };
}

interface SaveResult {
  name: string;
  conflict?: boolean;
  modified: string;
  status: string;
  grand_total: number;
  subtotal: number;
  tax_total: number;
  appended_items: { client_key: string; name: string }[];
  guest_checks: GuestCheck[];
}

export class OrderConflict extends Error {
  constructor(public readonly orderName: string) {
    super("This order has changed. Reopen it from the order list before continuing.");
    this.name = "OrderConflict";
  }
}

export async function saveOrder(draft: OrderDraft): Promise<OrderDraft> {
  if (
    !draft.lines.length ||
    draft.lines.some(
      (row) => !Number.isFinite(row.qty) || row.qty <= 0 || (row.whole && !Number.isInteger(row.qty))
    )
  )
    throw new Error("Review the order quantities before saving.");
  const sent = ["Confirmed", "In Preparation", "Ready"].includes(draft.status || "");
  const hasChecks = !!draft.guest_checks?.length;
  const pending = draft.lines.filter(
    (row) => !sent || (!row.locked && (!hasChecks || !row.order_item_name))
  );
  if (!draft.name && !draft.client_id)
    throw new Error("Start a new order to obtain a register request ID.");
  const result = await rpc<SaveResult>(
    draft.name ? "save_order" : "rms.api.retail_register.create_order",
    {
      ...(draft.name ? {} : { request_id: draft.client_id }),
      order_data: JSON.stringify({
        store: draft.store,
        restaurant_brand: draft.brand,
        order_type: draft.order_type,
        customer: draft.customer,
        name: draft.name,
        expected_modified: draft.modified,
        dining_table: draft.dining_table,
        dining_area: draft.dining_area,
        external_reference: draft.external_reference,
        order_notes: draft.order_notes || "",
        discount_type: draft.discount_type,
        discount_value: draft.discount_value,
        discount_reason: draft.discount_reason,
        discount_scope: draft.discount_scope,
        edit_pending_items: sent && !hasChecks,
        items: pending.map((row) => ({
          client_key: row.key,
          order_item_name: row.order_item_name,
          selling_product: row.product,
          option_parent: row.option_parent,
          qty: row.qty,
          notes: row.notes,
          modifiers: row.modifiers,
        })),
      }),
    }
  );
  if (result.conflict) throw new OrderConflict(result.name);
  const names = new Map(result.appended_items.map((row) => [row.client_key, row.name]));
  const saved = {
    ...draft,
    name: result.name,
    status: result.status,
    modified: result.modified,
    grand_total: result.grand_total,
    tax_total: result.tax_total,
    subtotal: result.subtotal,
    guest_checks: result.guest_checks,
    lines: draft.lines.map((row) => ({
      ...row,
      order_item_name: names.get(row.key) || row.order_item_name,
    })),
  };
  saveAnnotations(result.name, saved.lines);
  return saved;
}

export async function confirmOrder(
  draft: OrderDraft,
  onSaved: (draft: OrderDraft) => void
): Promise<OrderDraft> {
  let saved = draft;
  if (!draft.name || draft.lines.some((line) => !line.locked)) {
    saved = await saveOrder(draft);
    onSaved(saved);
    await rpc("confirm_order", { order_name: saved.name });
    // Confirmation committed even if the subsequent read loses its connection.
    onSaved({
      ...saved,
      status: "Confirmed",
      lines: saved.lines.map((row) => ({ ...row, locked: true })),
    });
  }
  const current = await loadOrder(saved.name!);
  const updated = { ...current, pendingDiscount: draft.pendingDiscount };
  onSaved(updated);
  if (["Paid", "Cancelled"].includes(updated.status || ""))
    throw new Error(`Order ${updated.name} is ${updated.status}.`);
  return updated;
}

export function roundPayable(value: number, method?: string) {
  if (method === "No Rounding") return Number(value.toFixed(2));
  if (method === "Round Up") return Math.ceil(value);
  if (method === "Round Down") return Math.floor(value);
  return Math.round(value);
}
