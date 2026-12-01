import { useEffect, useRef, useState } from "preact/hooks";
import JsBarcode from "jsbarcode";
import { OrderModal } from "./OrderDialogs";
import { rpc } from "./api";
import { translate, type Lang, type Product } from "./register";

type Code = { barcode: string; uom: string; price?: number; currency?: string };
export default function BarcodeLabels({
  store,
  brand,
  order_type,
  products,
  lang,
  close,
}: {
  store: string;
  brand: string;
  order_type: string;
  products: Product[];
  lang: Lang;
  close(): void;
}) {
  const t = translate(lang);
  const [item, select] = useState(""),
    [codes, setCodes] = useState<Code[]>([]),
    [code, setCode] = useState("");
  const [quantity, setQuantity] = useState(1),
    [layout, setLayout] = useState("3x7"),
    [detail, setDetail] = useState("");
  const [withPrice, setWithPrice] = useState(false),
    [error, fail] = useState(""),
    [busy, working] = useState(false);
  const product = products.find((p) => p.name === item),
    choice = codes.find((c) => c.barcode === code);
  const priced = choice?.price != null && !!choice.currency;
  useEffect(() => {
    let active = true;
    setCodes([]);
    setCode("");
    fail("");
    working(!!item);
    if (item)
      rpc<Code[]>("rms.api.retail_devices.label_codes", {
        store,
        brand,
        order_type,
        product: item,
      })
        .then((rows) => {
          if (active) {
            setCodes(rows);
            setCode(rows[0]?.barcode || "");
          }
        })
        .catch((e) => {
          if (active) fail(e.message);
        })
        .finally(() => {
          if (active) working(false);
        });
    return () => {
      active = false;
    };
  }, [store, brand, order_type, item]);
  const preview = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!code || !preview.current) return;
    try {
      JsBarcode(preview.current, code, {
        format: "CODE128",
        width: 2,
        height: 36,
        margin: 12,
        fontSize: 16,
      });
    } catch {
      preview.current.replaceChildren();
      fail(
        t(
          "This barcode cannot be represented on a Code 128 label.",
          "لا يمكن تمثيل هذا الباركود على ملصق Code 128.",
        ),
      );
    }
  }, [code]);
  function print() {
    if (
      !choice ||
      !product ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 420
    )
      return;
    let win: Window | null = null;
    try {
      // Render once before opening the sheet so unsupported characters get a useful error.
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      JsBarcode(svg, code, {
        format: "CODE128",
        width: 2,
        height: 45,
        margin: 12,
        displayValue: true,
        fontSize: 17,
      });
      win = window.open("", "_blank", "popup,width=840,height=740");
      if (!win)
        throw Error(
          t(
            "Allow pop-ups to print the label sheet.",
            "اسمح بالنوافذ المنبثقة لطباعة الملصقات.",
          ),
        );
      win.opener = null;
      const doc = win.document,
        [cols, rows] = layout.split("x").map(Number);
      doc.documentElement.dir = document.documentElement.dir;
      doc.title = t("Barcode labels", "ملصقات الباركود");
      const style = doc.createElement("style");
      style.textContent = `@page{size:A4;margin:8mm}*{box-sizing:border-box}body{margin:0;color:#111;font:10pt system-ui}section{width:194mm;height:280mm;display:grid;grid-template-columns:repeat(${cols},1fr);grid-template-rows:repeat(${rows},1fr);break-after:page}section:last-child{break-after:auto}article{padding:3mm;display:flex;flex-direction:column;align-items:center;justify-content:center;overflow:hidden;break-inside:avoid}b,small{max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}svg{max-width:100%;height:auto;max-height:20mm}`;
      doc.head.append(style);
      let page: HTMLElement | undefined;
      for (let i = 0; i < quantity; i++) {
        if (i % (cols * rows) === 0) {
          page = doc.createElement("section");
          doc.body.append(page);
        }
        const label = doc.createElement("article"),
          name = doc.createElement("b"),
          info = doc.createElement("small");
        name.textContent = product.title;
        info.textContent = [
          choice.uom,
          withPrice && priced ? choice.price?.toFixed(2) + " " + choice.currency : "",
          detail,
        ]
          .filter(Boolean)
          .join(" · ");
        label.append(name, svg.cloneNode(true), info);
        page!.append(label);
      }
      const sheet = win;
      sheet.requestAnimationFrame(() =>
        sheet.requestAnimationFrame(() => {
          if (!sheet.closed) sheet.print();
        }),
      );
    } catch (e) {
      win?.close();
      fail(String(e instanceof Error ? e.message : e));
    }
  }
  return (
    <OrderModal title={t("Barcode labels", "ملصقات الباركود")} onClose={close}>
      <form
        class="modal-body order-fields label-sheet-form"
        onSubmit={(e) => {
          e.preventDefault();
          print();
        }}
      >
        <label>
          {t("Product", "الصنف")}
          <select
            class="input"
            required
            value={item}
            onChange={(e) => select(e.currentTarget.value)}
          >
            <option value="">{t("Select product", "اختر الصنف")}</option>
            {products
              .filter((p) => !p.has_options)
              .map((p) => (
                <option key={p.name} value={p.name}>
                  {p.title}
                </option>
              ))}
          </select>
        </label>
        <label>
          {t("Unit and barcode", "الوحدة والباركود")}
          <select
            class="input"
            disabled={!codes.length}
            value={code}
            onChange={(e) => setCode(e.currentTarget.value)}
          >
            {codes.map((c) => (
              <option key={c.barcode} value={c.barcode}>
                {c.uom} · {c.barcode}
              </option>
            ))}
          </select>
        </label>
        {item && !busy && !codes.length && !error && (
          <small>
            {t(
              "No barcode is configured for this item.",
              "لا يوجد باركود لهذا الصنف.",
            )}
          </small>
        )}
        <label>
          {t("Labels", "عدد الملصقات")}
          <input
            class="input"
            type="number"
            min="1"
            max="420"
            step="1"
            required
            value={quantity || ""}
            onInput={(e) => setQuantity(Number(e.currentTarget.value))}
          />
        </label>
        <label>
          {t("A4 sheet", "ورقة A4")}
          <select
            class="input"
            value={layout}
            onChange={(e) => setLayout(e.currentTarget.value)}
          >
            <option value="3x7">3 × 7</option>
            <option value="2x5">2 × 5</option>
          </select>
        </label>
        <label>
          {t(
            "Batch or serial text (optional)",
            "رقم الدفعة أو التسلسل (اختياري)",
          )}
          <input
            class="input"
            maxLength={80}
            value={detail}
            onInput={(e) => setDetail(e.currentTarget.value)}
          />
        </label>
        <label>
          <input
            type="checkbox"
            disabled={!priced}
            checked={priced && withPrice}
            onChange={(e) => setWithPrice(e.currentTarget.checked)}
          />{" "}
          {t("Include catalog price", "إظهار سعر الكتالوج")}
        </label>
        {choice && product && (
          <div class="label-preview">
            <b>{product.title}</b>
            <svg ref={preview} aria-label={code} />
            <small>
              {[
                choice.uom,
                withPrice && priced
                  ? choice.price?.toFixed(2) + " " + choice.currency
                  : "",
                detail,
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <button class="button primary" disabled={busy || !choice}>
          {t("Print labels", "طباعة الملصقات")}
        </button>
      </form>
    </OrderModal>
  );
}
