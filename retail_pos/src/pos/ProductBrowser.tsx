import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Icon } from "../Icon";
import type { ShellProduct, ShellProps } from "../Shell";
import { readJSON, writeJSON } from "../register";

type Translate = (en: string, ar: string) => string;
const pageSize = 96;
const hues = [152, 45, 255, 20, 200, 95, 310, 65, 230, 350];

function monogram(title: string) {
  const words = title.split(/\s+/).filter(word => /^[\p{L}]/u.test(word));
  return (words.length > 1 ? words.slice(0, 2).map(word => Array.from(word)[0]).join("") : Array.from(words[0] || title).slice(0, 2).join("")).toUpperCase();
}

const lowStock = 20;
/** Items that do not track stock have no level and show no quantity. */
const stockLevel = (stock?: number | null) => stock == null ? "" : stock <= 0 ? "out" : stock < lowStock ? "low" : "in";

export function ProductBrowser({ p, t, format, matches, term, active, onAdd, onReset }: {
  p: ShellProps;
  t: Translate;
  format(n: number): string;
  matches: ShellProduct[];
  /** Search text without the quantity prefix. */
  term: string;
  /** Result that Enter adds. */
  active: number;
  onAdd(product: ShellProduct): void;
  onReset(): void;
}) {
  const favoritesKey = "rms.retail-pos.favorites." + p.cashier + "." + p.store;
  const [category, setCategory] = useState("");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [allCategories, setAllCategories] = useState(false);
  const [favorites, setFavorites] = useState(() => {
    const saved = readJSON<unknown>("localStorage", favoritesKey);
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
  });
  const [view, setView] = useState<"grid" | "list">(
    () => readJSON("localStorage", "rms.retail-pos.product-view") === "list" ? "list" : "grid");
  const [limit, setLimit] = useState(pageSize);
  const scroller = useRef<HTMLDivElement>(null);
  const parents = useMemo(() => new Map(p.categories.map(row => [row.name, row.parent_product_category])), [p.categories]);
  const hue = useMemo(() => new Map(p.categories.map((row, i) => [row.name, hues[i % hues.length]])), [p.categories]);
  useEffect(() => {
    if (category && !parents.has(category)) setCategory("");
  }, [category, parents]);
  function ancestors(name: string) {
    const names = new Set<string>();
    while (name && !names.has(name)) {
      names.add(name);
      name = parents.get(name) || "";
    }
    return names;
  }
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const product of p.products)
      for (const name of ancestors(product.product_category)) result.set(name, 1 + (result.get(name) || 0));
    return result;
  }, [p.products, parents]);
  // A search covers the whole catalog. A category left selected must not hide the item being looked for.
  const shown = useMemo(() => term ? matches : matches.filter(product =>
    (!category || ancestors(product.product_category).has(category)) && (!onlyFavorites || favorites.has(product.name))
  ), [matches, term, category, parents, onlyFavorites, favorites]);
  useEffect(() => {
    setLimit(pageSize);
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [term, category, onlyFavorites, view]);
  useEffect(() => {
    if (term) scroller.current?.querySelector(".is-next")?.scrollIntoView({ block: "nearest" });
  }, [active, term]);
  const inCart = useMemo(() => {
    const result = new Map<string, number>();
    for (const line of p.lines)
      if (line.product) result.set(line.product, Number(((result.get(line.product) || 0) + line.qty).toFixed(4)));
    return result;
  }, [p.lines]);
  function toggleFavorite(id: string) {
    const next = new Set(favorites);
    if (!next.delete(id)) next.add(id);
    setFavorites(next);
    writeJSON("localStorage", favoritesKey, [...next]);
  }
  function chooseView(next: "grid" | "list") {
    setView(next);
    writeJSON("localStorage", "rms.retail-pos.product-view", next);
  }
  const chip = (key: string, label: string, count: number | undefined, pressed: boolean, choose: () => void, color?: number) => (
    <button key={key} type="button" class="rx-chip" aria-pressed={pressed} onClick={choose}
      style={color === undefined ? undefined : { "--hue": color }}>
      {color !== undefined && <i />}<span dir="auto">{label}</span>{count !== undefined && <small>{count}</small>}
    </button>
  );
  return (
    <section class="rx-browser" aria-label={t("Products", "الأصناف")}>
      <div class="rx-browser-bar">
        {term ? (
          <p class="rx-result-count" role="status">
            <b>{shown.length}</b> {t("results for", "نتيجة لـ")} <bdi>“{term}”</bdi>
          </p>
        ) : (
          <div class={"rx-chips" + (allCategories ? " is-open" : "")} role="group" aria-label={t("Product category", "قسم الأصناف")}>
            {chip("all", t("All", "الكل"), p.products.length, !category && !onlyFavorites, () => { setCategory(""); setOnlyFavorites(false); })}
            <button type="button" class="rx-chip" aria-pressed={onlyFavorites}
              onClick={() => { setOnlyFavorites(!onlyFavorites); setCategory(""); }}>
              <Icon name="star" size={15} /><span>{t("Favorites", "المفضلة")}</span>
            </button>
            {p.categories.map(row => chip(row.name, row.title, counts.get(row.name) || 0, category === row.name,
              () => { setCategory(category === row.name ? "" : row.name); setOnlyFavorites(false); }, hue.get(row.name)))}
          </div>
        )}
        <div class="rx-browser-tools">
          {!term && p.categories.length > 4 && <button type="button" class="rx-icon" aria-expanded={allCategories}
            aria-label={allCategories ? t("Collapse categories", "طي الأقسام") : t("Show all categories", "عرض كل الأقسام")}
            title={allCategories ? t("Collapse categories", "طي الأقسام") : t("Show all categories", "عرض كل الأقسام")}
            onClick={() => setAllCategories(!allCategories)}><Icon name={allCategories ? "chevronUp" : "chevronDown"} size={18} /></button>}
          <button type="button" class="rx-icon" onClick={() => chooseView(view === "grid" ? "list" : "grid")}
            aria-label={view === "grid" ? t("Show products as a list", "عرض الأصناف كقائمة") : t("Show products as tiles", "عرض الأصناف كبطاقات")}
            title={view === "grid" ? t("Show products as a list", "عرض الأصناف كقائمة") : t("Show products as tiles", "عرض الأصناف كبطاقات")}>
            <Icon name={view === "grid" ? "list" : "grid"} size={18} />
          </button>
          {p.onCreateItem && <button type="button" class="rx-icon" onClick={p.onCreateItem}
            aria-label={t("Create item", "إنشاء صنف")} title={t("Create item", "إنشاء صنف")}><Icon name="plus" size={19} /></button>}
        </div>
      </div>
      {p.catalogBasePrices && <p class="rx-base-prices">
        {t("Tiles show base prices. The ticket uses the selected price list.", "البطاقات تعرض السعر الأساسي. الفاتورة تستخدم قائمة الأسعار المختارة.")}
      </p>}
      <div ref={scroller} class={"rx-products is-" + view}
        onScroll={event => {
          const el = event.currentTarget;
          if (limit < shown.length && el.scrollHeight - el.scrollTop - el.clientHeight < 500)
            setLimit(count => Math.min(shown.length, count + pageSize));
        }}>
        {shown.slice(0, limit).map((product, index) => {
          const qty = inCart.get(product.name) || 0;
          const favorite = favorites.has(product.name);
          const level = stockLevel(product.stock);
          const stockLabel = level && (level === "out" ? t("Out of stock", "نفد المخزون") : `${product.stock} ${t("in stock", "متاح")}`);
          return (
            <article key={product.name} style={{ "--hue": hue.get(product.product_category) ?? hues[0] }}
              class={"rx-product" + (level ? " is-" + level : "") + (qty ? " is-in-cart" : "") + (term && index === active ? " is-next" : "")}>
              <button type="button" class="rx-product-add" disabled={p.busy || (product.price === null && !product.has_options)}
                aria-label={[t("Add", "إضافة") + " " + product.title, stockLabel].filter(Boolean).join(" · ")} title={[product.title, stockLabel].filter(Boolean).join(" · ")} onClick={() => onAdd(product)}>
                <span class="rx-art">
                  {product.image
                    ? <img loading="lazy" decoding="async" src={product.image} alt="" />
                    : <span aria-hidden="true">{monogram(product.title)}</span>}
                </span>
                <span class="rx-product-text">
                  <strong dir="auto">{product.title}</strong>
                  {view === "list" && <small dir="auto">{[product.item_code, product.uom].filter(Boolean).join(" · ")}</small>}
                  <b class="rx-price" dir="ltr">{product.price !== null ? format(product.price) : product.has_options ? t("Options", "خيارات") : t("No price", "بدون سعر")}</b>
                  {level && <span class="rx-stock" dir="ltr">{product.stock}</span>}
                </span>
              </button>
              {qty > 0 && <span class="rx-qty-badge" key={qty}>{qty}</span>}
              <button type="button" class="rx-favorite" aria-pressed={favorite} onClick={() => toggleFavorite(product.name)}
                aria-label={(favorite ? t("Remove favorite", "إزالة من المفضلة") : t("Add favorite", "إضافة إلى المفضلة")) + " " + product.title}>
                <Icon name="star" size={16} />
              </button>
            </article>
          );
        })}
        {p.loadingScanner && !p.products.length && Array.from({ length: 12 }, (_, i) => <span key={i} class="rx-skeleton" aria-hidden="true" />)}
        {!shown.length && !p.loadingScanner && (
          <div class="rx-empty">
            <Icon name={onlyFavorites && !term ? "star" : "search"} size={30} />
            <h3>{onlyFavorites && !term ? t("No favorites yet", "لا توجد مفضلة بعد") : t("No matching products", "لا توجد أصناف مطابقة")}</h3>
            <p>{onlyFavorites && !term
              ? t("Tap the star on a product to keep it here.", "اضغط على النجمة في الصنف ليظهر هنا.")
              : t("Check the spelling, or scan the barcode.", "راجع الاسم أو امسح الباركود.")}</p>
            <button type="button" class="rx-button" onClick={() => { setCategory(""); setOnlyFavorites(false); onReset(); }}>
              {t("Show all products", "عرض كل الأصناف")}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
