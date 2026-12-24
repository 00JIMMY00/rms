import { rpc } from "./api";

export interface OrderContext {
  receiptlessReturn?:boolean;
  /** The sale being returned from the register. */
  returnAgainst?:string;
  /** Scales the line prices to the refund, covering the sale's tax and discount. */
  returnRatio?:number;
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
  has_serial?: boolean;
  has_batch?: boolean;
  batches?: {name:string; expiry?:string; available:number}[];
  factor?: number;
  scanQty?: number;
  priceLabel?: boolean;
  serial?: string;
  batch?: string;
  barcode?: string;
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
  priceLabel?:boolean;
  key: string;
  product: string;
  title: string;
  invoice_title?: string;
  price: number;
  qty: number;
  notes?: string;
  uom?: string;
  whole?: boolean;
  locked?: boolean;
  /** Most that can still be returned of this invoice line. */
  maxQty?: number;
  option_parent?: string;
  order_item_name?: string;
  itemCode?: string;
  factor?:number; serial?:string; batch?:string; barcode?:string;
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
  price_list?: string;
  customer: string;
  client_id?: string;
  invoice_details?: import("./InvoiceDetails").Details;
  lines: CartLine[];
  name?: string;
  modified?: string;
  status?: string;
  stock_warning?: string;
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
  discountApproval?: string;
  reservation_deposit_balance?: number;
  guest_checks?: GuestCheck[];
}

export function getConfig(
  product: string,
  { store, brand, order_type, receiptlessReturn }: OrderContext,
  uom?: string,
  batch?: string
) {
  return rpc<ProductConfig>("rms.api.retail_inventory.details", {
    product,
    store,
    brand,
    order_type,
    uom,
    batch,
    returning: Number(!!receiptlessReturn),
  });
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
    priceLabel:config.priceLabel, factor:config.factor, serial:config.serial,batch:config.batch,barcode:config.barcode,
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
    line.uom, line.factor ?? 1, line.warehouse || "", line.batch || "", line.serial || "",
    line.notes || "",
    choices,
    Object.entries(line.customFields || {}).sort(),
  ]);
}

export function addLine(lines: CartLine[], line: CartLine) {
  if(line.serial && lines.some(r=>r.serial===line.serial)) return lines;
  if (line.priceLabel) return [...lines, line];
  const signature = lineSignature(line);
  const index = lines.findIndex((row) => !row.locked && !row.priceLabel && lineSignature(row) === signature);
  if (index < 0) return [...lines, line];
  return lines.map((row, i) =>
    i === index ? { ...row, qty: Number((row.qty + line.qty).toFixed(6)) } : row
  );
}

// Register annotations follow a saved line within this browser tab only.
function annotationKey(order: string) {
  return "rms-retail:" + document.getElementById("app")?.dataset.user + ":annotations:" + order;
}

export function saveAnnotations(order: string, lines: CartLine[]) {
  try {
    const entries = lines.filter(
      (line) => line.key && Object.keys(line.customFields || {}).length
    );
    const key = annotationKey(order);
    if (entries.length)
      sessionStorage.setItem(
        key,
        JSON.stringify(
          Object.fromEntries(entries.map((line) => [line.key, line.customFields]))
        )
      );
    else sessionStorage.removeItem(key);
  } catch {
    /* Browser storage may be disabled on a shared register. */
  }
}

export function loadAnnotations(order: string): Record<string, CartLine["customFields"]> {
  try {
    return JSON.parse(sessionStorage.getItem(annotationKey(order)) || "{}") || {};
  } catch {
    return {};
  }
}

export function roundPayable(value: number, method?: string) {
  if (method === "No Rounding") return Number(value.toFixed(2));
  if (method === "Round Up") return Math.ceil(value);
  if (method === "Round Down") return Math.floor(value);
  return Math.round(value);
}
