import type {ProductConfig} from "./orders";
import type {Product} from "./register";

type Unit = {price: number | null; factor: number; whole: boolean; batch_rates: Record<string, number>};
type ScanProduct = Product & {
  option_only?: boolean;
  configuration?: ProductConfig;
  units: Record<string, Unit>;
  barcode_units: [string, string][];
  serials: [string, string | null][];
  batches: NonNullable<ProductConfig["batches"]>;
};
export type ScanSnapshot = {
  products: ScanProduct[];
  scale: {mask?: string; decimals: number};
  scan_tracking?: boolean;
};
type Translate = (en: string, ar: string) => string;
type Match = {product: ScanProduct; unit?: string; batch?: string; serial?: string};

// Scale price labels use the same six-place, half-even rounding as the server's Decimal division.
function priceLabelQuantity(digits: string, decimals: number, price: number) {
  const [mantissa, exponent = "0"] = String(price).toLowerCase().split("e");
  const [integer, fraction = ""] = mantissa.split(".");
  const power = 6 + fraction.length - Number(exponent) - decimals;
  const numerator = BigInt(digits) * 10n ** BigInt(Math.max(0, power));
  const denominator = BigInt(integer + fraction) * 10n ** BigInt(Math.max(0, -power));
  const quotient = numerator / denominator;
  const twiceRemainder = 2n * (numerator % denominator);
  const roundUp = twiceRemainder > denominator || (twiceRemainder === denominator && quotient % 2n === 1n);
  return Number(quotient + (roundUp ? 1n : 0n)) / 1e6;
}

export class ScanCatalog {
  readonly menu: Product[];
  private products = new Map<string, ScanProduct>();
  private barcodes = new Map<string, Match>();
  private items = new Map<string, Match>();
  private tracking = new Map<string, Match>();
  constructor(private snapshot: ScanSnapshot) {
    this.menu = snapshot.products.filter(row => !row.option_only);
    for (const product of snapshot.products) {
      this.products.set(product.name, product);
      if (product.item_code) this.items.set(product.item_code.toLowerCase(), {product});
      for (const [barcode, unit] of product.barcode_units)
        this.barcodes.set(barcode.toLowerCase(), {product, unit});
      if (snapshot.scan_tracking) {
        for (const {name} of product.batches) this.tracking.set(name.toLowerCase(), {product, batch: name});
        for (const [serial, batch] of product.serials)
          this.tracking.set(serial.toLowerCase(), {product, serial, batch: batch || undefined});
      }
    }
  }
  config(name: string, uom?: string, batch?: string): ProductConfig {
    const p = this.products.get(name);
    if (!p) throw new Error("Item unavailable in this register.");
    const unit = uom || p.uom || "";
    const info = Object.hasOwn(p.units, unit) ? p.units[unit] : undefined;
    if (!p.has_options && !info) throw new Error("Unavailable selling unit: " + unit);
    if (batch && !p.batches.some(row => row.name === batch)) throw new Error("Unavailable batch: " + batch);
    return {
      options: [], modifier_groups: [], ...p.configuration, name, title: p.title,
      has_options: !!p.has_options, uom: unit, price_list: p.price_list,
      price: batch && info && Object.hasOwn(info.batch_rates, batch) ? info.batch_rates[batch] : info?.price ?? p.price,
      factor: info?.factor, must_be_whole_number: info?.whole ?? p.must_be_whole_number,
      has_batch: p.has_batch, has_serial: p.has_serial, batches: p.batches, warehouse: p.warehouse, item_code: p.item_code,
    };
  }
  scan(code: string, t: Translate, fallback?: string): ProductConfig {
    const raw = code.trim();
    if (!raw || raw.length > 140) throw new Error(t("Enter a valid barcode.", "أدخل باركود صالحًا."));
    const key = raw.toLowerCase();
    let match = this.barcodes.get(key);
    let qty = 1, priceLabel = false, byName = false;
    let labelDigits: string | undefined;
    if (!match && this.snapshot.scale.mask) {
      const {mask, decimals} = this.snapshot.scale;
      const parts = /^([0-9]+)(I+)(W+|P+)(X?)$/.exec(mask);
      if (!parts || decimals < 0 || decimals > 6)
        throw new Error(t("Correct the scale label format on the POS Profile.", "راجع إعدادات باركود الميزان."));
      const [, prefix, item, value, checksum] = parts;
      if (raw.startsWith(prefix)) {
        if (raw.length !== mask.length || !/^[0-9]+$/.test(raw))
          throw new Error(t("Invalid scale label.", "باركود الميزان غير صالح."));
        if (checksum && [...raw].reverse().reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10)
          throw new Error(t("Invalid scale check digit.", "رقم التحقق لباركود الميزان غير صالح."));
        const start = prefix.length + item.length;
        const sku = raw.slice(prefix.length, start);
        match = this.barcodes.get(sku) || this.items.get(sku);
        labelDigits = raw.slice(start, start + value.length);
        if (!Number(labelDigits)) throw new Error(t("Scale value must be positive.", "يجب أن تكون قيمة الميزان موجبة."));
        priceLabel = value.startsWith("P");
      }
    }
    if (labelDigits === undefined) {
      match ??= this.items.get(key) || this.tracking.get(key);
      if (!match && fallback) {
        const product = this.products.get(fallback);
        if (product) { match = {product}; byName = true; }
      }
    }
    if (!match) throw new Error(t("No sellable item matches this scan.", "لا يوجد صنف للبيع مطابق للمسح."));
    const config = this.config(match.product.name, match.unit, match.batch);
    if (labelDigits !== undefined) {
      if (priceLabel && !(Number(config.price) > 0))
        throw new Error(t("Scale label requires a positive price.", "يتطلب باركود الميزان سعرًا موجبًا."));
      const decimals = this.snapshot.scale.decimals;
      qty = priceLabel ? priceLabelQuantity(labelDigits, decimals, Number(config.price)) : Number(labelDigits) / 10 ** decimals;
      if (config.must_be_whole_number && !Number.isInteger(qty))
        throw new Error(t("This unit requires a whole quantity.", "تتطلب هذه الوحدة كمية صحيحة."));
    }
    // Text typed to find a product is not its barcode.
    return {...config, barcode: byName ? config.barcode : raw, scanQty: qty, priceLabel, serial: match.serial, batch: match.batch};
  }
}

const lifetime = 12 * 60 * 60 * 1000;
type Cached = {updated: number; snapshot: ScanSnapshot};
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("rms-retail-scanner", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("catalogs").createIndex("updated", "updated");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function readCatalog(key: string): Promise<ScanSnapshot | undefined> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction("catalogs").objectStore("catalogs").get(key);
      request.onsuccess = () => {
        const data: Cached | undefined = request.result;
        resolve(data && data.updated > Date.now() - lifetime ? data.snapshot : undefined);
      };
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
export async function writeCatalog(key: string, snapshot: ScanSnapshot) {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("catalogs", "readwrite");
      const store = tx.objectStore("catalogs");
      store.put({updated: Date.now(), snapshot}, key);
      const expired = store.index("updated").openKeyCursor(IDBKeyRange.upperBound(Date.now() - lifetime));
      expired.onsuccess = () => {
        const cursor = expired.result;
        if (cursor) { store.delete(cursor.primaryKey); cursor.continue(); }
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
