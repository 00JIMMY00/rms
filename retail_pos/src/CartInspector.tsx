import { useLayoutEffect, useState } from "preact/hooks";
import { Icon } from "./Icon";
import type { CartLine } from "./orders";
import { translate, type Lang, type Product } from "./register";

export type RemovedLines = {
  scope: string;
  rows: { line: CartLine; index: number }[];
};

export function restoreLines(current: CartLine[], removed: RemovedLines["rows"]) {
  const next = current.slice();
  for (const { line, index } of removed) {
    if (!next.some((row) => row.key === line.key)) next.splice(Math.min(index, next.length), 0, line);
  }
  return next;
}

function Quantity({
  line,
  label,
  editable,
  change,
}: {
  line: CartLine;
  label: string;
  editable: boolean;
  change: (qty: number) => void;
}) {
  const [text, setText] = useState(String(line.qty));
  useLayoutEffect(() => setText(String(line.qty)), [line.key, line.qty]);
  return (
    <label class="inspector-field">
      <span>{label}</span>
      <input
        aria-label={label}
        inputMode={line.whole ? "numeric" : "decimal"}
        readOnly={!editable}
        value={text}
        onInput={(e) => setText(e.currentTarget.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            e.stopPropagation();
            e.currentTarget.value = String(line.qty);
            e.currentTarget.blur();
          }
        }}
        onBlur={(e) => {
          const number = Number(e.currentTarget.value.trim());
          if (number > 0 && Number.isFinite(number) && (!line.whole || Number.isInteger(number))) {
            if (number !== line.qty && editable) change(number);
            setText(String(number));
          } else setText(String(line.qty));
        }}
      />
    </label>
  );
}

export function ItemInspector({
  line,
  product,
  parent,
  lang,
  currency,
  editable,
  stockUsed,
  index,
  count,
  close,
  move,
  quantity,
  note,
  configure,
  editPrice,
  remove,
}: {
  line: CartLine;
  product?: Product;
  parent?: Product;
  lang: Lang;
  currency: string;
  editable: boolean;
  stockUsed: number;
  index: number;
  count: number;
  close: () => void;
  move: (step: number) => void;
  quantity: (qty: number) => void;
  note: (value: string) => void;
  configure: (variant: boolean) => void;
  editPrice?: () => void;
  remove: () => void;
}) {
  const t = translate(lang);
  const price = (amount: number) =>
    amount.toLocaleString(lang === "ar" ? "ar-EG" : "en-EG", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const image = product?.image || parent?.image;
  const warehouse = line.warehouse || product?.warehouse;
  const stock = product?.stock;
  const base = line.price - line.modifiers.reduce((sum, row) => sum + row.selling_price * row.qty, 0);
  return (
    <section class="item-inspector" aria-label={t("Item details", "تفاصيل الصنف")}>
      <header class="inspector-heading">
        <Icon name="sliders" size={16} />
        <h2>{t("Item details", "تفاصيل الصنف")}</h2>
        <span>
          {index + 1}/{count}
        </span>
        <button
          class="icon-button"
          onClick={close}
          aria-label={t("Close item inspector", "إغلاق تفاصيل الصنف")}
        >
          <Icon name="x" size={17} />
        </button>
      </header>
      <div class="inspector-scroll">
        <div class="inspector-product">
          <div class="inspector-art">
            {image ? (
              <img src={image} alt="" width="62" height="62" style={{ objectFit: "contain" }} />
            ) : (
              <Icon name="package" size={36} />
            )}
          </div>
          <div>
            <strong>{line.title}</strong>
            <small dir="auto">
              {product?.barcodes?.[0] || line.itemCode || product?.item_code || line.product}
            </small>
            <span>
              {product?.category_title ||
                parent?.category_title ||
                product?.product_category ||
                parent?.product_category}
            </span>
          </div>
        </div>
        <div class="inspector-section inspector-price-section">
          <div class="inspector-section-label">
            <span>{t("Selling details", "تفاصيل البيع")}</span>
            <span class="inspector-rate-badge">{t("RMS price", "سعر RMS")}</span>
          </div>
          {editPrice && <button class="button secondary" onClick={editPrice}>{t("Edit item pricing","تعديل تسعير الصنف")}</button>}
          {line.option_parent && (
            <div class="inspector-field">
              <span>{t("Item variant", "نوع الصنف")}</span>
              <button class="button secondary" disabled={!editable} onClick={() => configure(true)}>
                {line.title}
                <Icon name="chevronDown" size={13} />
              </button>
            </div>
          )}
          <label class="inspector-field">
            <span>{t("Selling unit", "وحدة البيع")}</span>
            <input readOnly value={line.uom || "—"} />
          </label>
          <div class="inspector-fields-pair">
            <Quantity
              line={line}
              label={t("Item quantity", "كمية الصنف")}
              editable={editable}
              change={quantity}
            />
            <label class="inspector-field">
              <span>{t("Item unit price", "سعر وحدة الصنف")}</span>
              <input readOnly value={price(line.price)} />
            </label>
          </div>
          {(product?.has_modifiers || line.modifiers.length > 0 || line.option_parent) && (
            <div class="inspector-field">
              <span>{t("Options and extras", "الاختيارات والإضافات")}</span>
              {line.modifiers.map((mod) => (
                <small key={mod.modifier_group + mod.modifier_product}>
                  {mod.title} × {mod.qty} · {price(mod.selling_price)}
                </small>
              ))}
              <button class="button secondary" onClick={() => configure(false)} disabled={!editable}>
                <Icon name="edit" size={13} />
                {t("Edit extras", "تعديل الإضافات")}
              </button>
            </div>
          )}
          <div class="inspector-price-source">
            <span>{t("Price source", "مصدر السعر")}</span>
            <strong>{line.priceList || t("Selling Product", "صنف البيع")}</strong>
            <small>
              {price(base)} {currency}
            </small>
          </div>
        </div>
        <div class="inspector-section">
          <div class="inspector-section-label">
            <span>{t("Stock & fulfillment", "المخزون والتوريد")}</span>
            <Icon name="package" size={14} />
          </div>
          <label class="inspector-field">
            <span>{t("Warehouse", "المخزن")}</span>
            <input value={warehouse || "—"} readOnly />
          </label>
          {stock != null && (
            <div class="inspector-stock">
              <span>
                <small>{t("Available", "المتاح")}</small>
                <b>
                  {stock}
                  <em>{line.uom}</em>
                </b>
              </span>
              <span>
                <small>{t("After this cart", "بعد هذه السلة")}</small>
                <b class={stock - stockUsed < 3 ? "is-low" : ""}>
                  {Number((stock - stockUsed).toFixed(6))}
                  <em>{line.uom}</em>
                </b>
              </span>
            </div>
          )}
        </div>
        <div class="inspector-section">
          <label class="inspector-field">
            <span>{t("Item note", "ملاحظة الصنف")}</span>
            <textarea
              aria-label={t("Item note", "ملاحظة الصنف")}
              value={line.notes || ""}
              maxLength={1000}
              readOnly={!editable}
              rows={2}
              onInput={(e) => note(e.currentTarget.value)}
            />
          </label>
        </div>
        <div class="inspector-summary">
          <div class="inspector-line-total">
            <strong>{t("Line total", "إجمالي الصنف")}</strong>
            <strong>
              {price(line.price * line.qty)} <small>{currency}</small>
            </strong>
          </div>
        </div>
      </div>
      <footer class="inspector-footer">
        <button
          aria-label={t("Previous item details", "تفاصيل الصنف السابق")}
          disabled={index === 0}
          onClick={() => move(-1)}
        >
          <Icon name={lang === "ar" ? "chevronRight" : "chevronLeft"} size={16} />
        </button>
        <button
          aria-label={t("Next item details", "تفاصيل الصنف التالي")}
          disabled={index + 1 >= count}
          onClick={() => move(1)}
        >
          <Icon name={lang === "ar" ? "chevronLeft" : "chevronRight"} size={16} />
        </button>
        <button class="inspector-remove" disabled={!editable} onClick={remove}>
          <Icon name="trash" size={14} />
          {t("Remove item", "حذف الصنف")}
        </button>
      </footer>
    </section>
  );
}

export function BatchActions({
  lang,
  count,
  remove,
  discount,
  clear,
  allowed,
  busy,
}: {
  lang: Lang;
  count: number;
  remove: () => void;
  discount?: () => void;
  clear: () => void;
  allowed: boolean;
  busy: boolean;
}) {
  const t = translate(lang);
  return (
    <div
      class="batch-actions"
      role="region"
      aria-label={t("Selected item actions", "إجراءات الأصناف المحددة")}
    >
      <span class="batch-count">
        <b>{count}</b> {t("selected", "محدد")}
      </span>
      {discount && (
        <button class="batch-clear-discount" disabled={busy} onClick={discount}>
          <Icon name="percent" size={13} />
          {t("Order discount", "خصم الطلب")}
        </button>
      )}
      <button class="batch-remove" disabled={!allowed} onClick={remove}>
        <Icon name="trash" size={14} />
        {t("Remove", "حذف")}
      </button>
      <button
        class="batch-dismiss"
        aria-label={t("Clear item selection", "إلغاء تحديد الأصناف")}
        onClick={clear}
      >
        <Icon name="x" size={15} />
      </button>
    </div>
  );
}

export function RemovalToast({
  lang,
  removed,
  undo,
  dismiss,
}: {
  lang: Lang;
  removed: RemovedLines;
  undo: () => void;
  dismiss: () => void;
}) {
  const t = translate(lang);
  return (
    <div class="undo-toast" role="status">
      <Icon name="trash" size={16} />
      <span>
        <b>
          {removed.rows.length === 1
            ? removed.rows[0].line.title
            : removed.rows.length + " " + t("items", "أصناف")}
        </b>{" "}
        {t("removed", "تم الحذف")}
      </span>
      <button onClick={undo}>
        {t("Undo", "تراجع")} <kbd>⌘/Ctrl Z</kbd>
      </button>
      <button class="undo-dismiss" aria-label={t("Dismiss undo", "إغلاق التراجع")} onClick={dismiss}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}
