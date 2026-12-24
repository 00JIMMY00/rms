import { rpc } from "./api";
import type { OrderDraft } from "./orders";
import type { Choice, Preferences, ShellProduct } from "./Shell";

export type Lang = "en" | "ar";
export interface PaymentMethod {
  mode_of_payment: string;
  type?: string;
  default?: number;
}
export interface OrderType extends Choice {
  require_table: boolean;
  require_external_reference: boolean;
  tax_template: string;
}
export interface Boot {
  pending_closings?: {name: string; failed: boolean; error?: string}[];
  stores: Choice[];
  store?: Choice;
  brands?: (Choice & { is_default: boolean; pos_rounding_method: string })[];
  order_types?: OrderType[];
  currency?: string;
  permissions: Record<string, boolean>;
  session?: {
    name: string;
    status: string;
    user_full_name: string;
    payments: PaymentMethod[];
    business_date: string;
    drawer?: Drawer | null;
  };
  drawer?: Drawer | null;
}
export interface Drawer {
  name: string;
  title: string;
  main_safe?: string;
  carried?: number | null;
}
export interface ReceiptPrinter {
  name: string;
  channel?: string;
  queue_name?: string;
}
export interface Profile {
  workstation_usb?: boolean;
  default_printer?: string;
  profile_printer?: string;
  receipt_printer?: ReceiptPrinter | null;
  printer_choices?: ReceiptPrinter[] | null;
  can_create_item?:boolean;
  allow_partial_payment?: boolean;
  auto_receipt?: boolean;
  pos_profile: string;
  company?: string;
  company_logo?: string | null;
  customer: string;
  payments: PaymentMethod[];
  selling_price_list: string;
  manual_discount_scope: string;
  currency: string;
}
export interface Product extends ShellProduct {
  warehouse?: string;
  item_code?: string;
  category_title?: string;
  price_list?: string;
  must_be_whole_number: boolean;
}
export interface Held {
  name: string;
  status: string;
  grand_total: number;
}
export interface Workstation {
  boot: Boot;
  profile?: Profile;
  profileError?: string;
  ordersError?: string;
  held: Held[];
}

export function readJSON<T>(storage: "localStorage" | "sessionStorage", key: string): T | undefined {
  try {
    return JSON.parse(window[storage].getItem(key) || "null") ?? undefined;
  } catch {
    return undefined;
  }
}
export function writeJSON(storage: "localStorage" | "sessionStorage", key: string, value: unknown) {
  try {
    window[storage].setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export async function bootstrap(store?: string): Promise<Workstation> {
  const boot = await rpc<Boot>("get_bootstrap", { store, allow_store_fallback: 1 });
  if (!boot.store) return { boot, held: [] };
  const [profile, held] = await Promise.allSettled([
    rpc<Profile>("get_pos_context", { store: boot.store.name }),
    boot.session && boot.permissions.can_view_open_orders
      ? rpc<Held[]>("rms.api.retail_invoice.held", { session_name: boot.session.name })
      : Promise.resolve([]),
  ]);
  return {
    boot,
    profile: profile.status === "fulfilled" ? profile.value : undefined,
    profileError:
      profile.status === "rejected" ? String(profile.reason.message || profile.reason) : undefined,
    held: held.status === "fulfilled" ? held.value : [],
    ordersError: held.status === "rejected" ? String(held.reason.message || held.reason) : undefined,
  };
}

export function newDraft({ boot, profile }: Workstation, previous?: OrderDraft): OrderDraft {
  const brand = boot.brands?.find((b) => b.is_default) || boot.brands?.[0];
  const type =
    boot.order_types?.find((o) => !o.require_table && !o.require_external_reference) ||
    boot.order_types?.[0];
  // getRandomValues also works on local-network registers served over HTTP.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
  return {
    store: boot.store?.name || "",
    brand: previous?.brand || brand?.name || "",
    order_type: previous?.order_type || type?.name || "",
    customer: profile?.customer || "",
    lines: [],
    client_id: id,
  };
}
export const defaults: Preferences = {
  theme: "day",
  density: "compact",
  columns: { barcode: true, discount: false },
  showCatalog: true,
};
export const translate = (lang: Lang) => (en: string, ar: string) => lang === "ar" ? ar : en;
