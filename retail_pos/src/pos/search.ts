import { useMemo } from "preact/hooks";
import type { ShellProduct } from "../Shell";

/** "3*cola" adds three. A bare "3*" waits for the next scan or tap. */
export function parseQuery(raw: string) {
  const match = /^\s*(\d{1,4})\s*\*\s*(.*)$/.exec(raw);
  const times = match ? Number(match[1]) : 1;
  return match && times > 0 ? { times, term: match[2].trim() } : { times: 1, term: raw.trim() };
}

function rank(product: ShellProduct, text: string) {
  const title = product.title.toLocaleLowerCase();
  const codes = [product.item_code, ...(product.barcodes || [])].filter(Boolean).map(code => code!.toLocaleLowerCase());
  if (codes.includes(text)) return 0;
  if (title.startsWith(text)) return 1;
  if (title.includes(" " + text)) return 2;
  if (title.includes(text)) return 3;
  return codes.some(code => code.startsWith(text)) ? 4 : 5;
}

/** Closest matches first, so Enter adds what the cashier most likely meant. */
export function useProductMatches(products: ShellProduct[], term: string) {
  const text = term.toLocaleLowerCase();
  const index = useMemo(() => products.map(item =>
    [item.title, item.name, item.item_code, item.description, ...(item.barcodes || [])]
      .filter(Boolean).join("\n").toLocaleLowerCase()
  ), [products]);
  return useMemo(() => {
    if (!text) return products;
    return products.filter((_, i) => index[i].includes(text))
      .map(product => ({ product, order: rank(product, text) }))
      .sort((a, b) => a.order - b.order)
      .map(row => row.product);
  }, [products, index, text]);
}
