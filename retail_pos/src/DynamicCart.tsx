import { shortcutKey } from "./shortcuts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Icon, type IconName } from "./Icon";
import {
  heightFor,
  layoutFor,
  ordered,
  patchColumn,
  reorder,
  withLayout,
  type CartLayout,
  type Column,
} from "./cartLayout";
import type { ShellLine, ShellProps } from "./Shell";

type Cursor = { line: string; column: string };
type Resize = { id: string; start: number; original: number; width: number };
export function CellInput({
  value,
  numeric = false,
  whole = false,
  min,
  label,
  disabled,
  className,
  onCommit,
}: {
  value: string | number;
  numeric?: boolean;
  whole?: boolean;
  min?: number;
  label: string;
  disabled: boolean;
  className?: string;
  onCommit(value: string | number): void;
}) {
  // Keep an in-progress edit if a price preview or catalog update redraws the register.
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <input
      class={className}
      type={numeric ? "number" : "text"}
      step={whole ? 1 : "any"}
      min={min}
      tabIndex={-1}
      aria-label={label}
      disabled={disabled}
      placeholder="—"
      value={editing ?? value}
      data-original={String(value)}
      onFocus={(e) => {
        setEditing(e.currentTarget.value);
        e.currentTarget.select();
      }}
      onInput={(e) => setEditing(e.currentTarget.value)}
      onBlur={(e) => {
        const input = e.currentTarget,
          raw = input.value;
        setEditing(null);
        if (!input.validity.valid || (min != null && raw === "")) {
          input.value = String(value);
          return;
        }
        const next = numeric && raw !== "" ? Number(raw) : raw;
        if (typeof next === "number" && !Number.isFinite(next)) {
          input.value = String(value);
          return;
        }
        if (next !== value) onCommit(next);
      }}
    />
  );
}

// A preset drops its least useful columns on a narrow screen. Columns the cashier arranged stay put.
function fitColumns(columns: Column[], layout: CartLayout, viewport: number) {
  if (!viewport || layout.preset === "custom") return columns;
  const fitted = columns.slice();
  for (const id of ["barcode", "category", "code", "stock", "line"]) {
    if (fitted.reduce((sum, column) => sum + column.width, 96) <= viewport) break;
    const index = fitted.findIndex((column) => column.id === id);
    if (index >= 0) fitted.splice(index, 1);
  }
  return fitted;
}

export function DynamicCart({
  p,
  format,
  openStudio,
  focusSearch,
}: {
  p: ShellProps;
  format(n: number): string;
  openStudio(): void;
  focusSearch(): void;
}) {
  const t = (en: string, ar: string) => (p.lang === "ar" ? ar : en);
  const layout = layoutFor(p.preferences),
    chosen = ordered(layout).filter((c) => c.visible);
  const [viewport, setViewport] = useState(0);
  const cols = fitColumns(chosen, layout, viewport);
  const showItemQuantity = cols.some(column => column.id === "quantity");
  const showItemPrice = cols.some(column => column.id === "price");
  const change = (l: CartLayout) => p.onPreferences(withLayout(p.preferences, l));
  const name = (c: Column) => t(c.en, c.ar),
    dir = p.lang === "ar" ? -1 : 1;
  const latest = useRef(p);
  latest.current = p;
  const scroll = useRef<HTMLDivElement>(null),
    selectAll = useRef<HTMLInputElement>(null),
    anchor = useRef("");
  const [resize, setResize] = useState<Resize | null>(null),
    [drag, setDrag] = useState("");
  const [menu, setMenu] = useState<{ id: string; left: number; top: number } | null>(null);
  const menuEl = useRef<HTMLDivElement>(null),
    menuTrigger = useRef<HTMLElement | null>(null);
  const [cursor, setCursor] = useState<Cursor>({ line: "", column: "item" });
  const products = useMemo(() => new Map(p.products.map((item) => [item.name, item])), [p.products]);
  const cats = useMemo(
    () => new Map(p.categories.map((item) => [item.name, item.title])),
    [p.categories]
  );
  const selected = new Set(p.selectedIds),
    all = p.lines.length > 0 && p.lines.every((l) => selected.has(l.id));
  const focusedLine = p.lines.some((l) => l.id === cursor.line) ? cursor.line : p.lines[0]?.id;
  const columnIds = ["selection", ...cols.map((c) => c.id), "actions"];
  const focusedColumn = columnIds.includes(cursor.column) ? cursor.column : cols[0]?.id;
  const widths = cols.map((c) => (resize?.id === c.id ? resize.width : c.width));
  const minWidth = widths.reduce((sum, w) => sum + w, 96);
  const flex = cols.some((c) => c.id === "item")
    ? cols.findIndex((c) => c.id === "item")
    : Math.max(0, cols.length - 1);
  widths[flex] += Math.max(viewport - minWidth, 0);
  const pinnedWidth = cols.reduce((sum, c, i) => sum + (c.pin ? widths[i] : 0), 0);
  const canPin = minWidth <= viewport || pinnedWidth < viewport - 96 - Math.min(viewport / 4, 100);
  const offsets = new Map<string, number>();
  if (canPin) {
    let start = 30,
      end = 66;
    cols.forEach((c, i) => {
      if (c.pin === "start") {
        offsets.set(c.id, start);
        start += widths[i];
      }
    });
    for (let i = cols.length - 1; i >= 0; i--) {
      if (cols[i].pin === "end") {
        offsets.set(cols[i].id, end);
        end += widths[i];
      }
    }
  }
  const styleFor = (c: Column) => ({
    textAlign: c.align,
    ...(offsets.has(c.id)
      ? {
          position: "sticky" as const,
          [c.pin === "start" ? "insetInlineStart" : "insetInlineEnd"]: offsets.get(c.id) + "px",
        }
      : {}),
  });
  function move(c: Column, delta: number) {
    const next = cols[cols.findIndex((v) => v.id === c.id) + delta];
    if (next) change(reorder(layout, c.id, next.id));
  }
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    setViewport(el.clientWidth);
    const ro = new ResizeObserver(() => setViewport(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (selectAll.current)
      selectAll.current.indeterminate = !all && p.lines.some((l) => selected.has(l.id));
  }, [p.selectedIds, p.lines, all]);
  function closeMenu(restore = false) {
    setMenu(null);
    if (restore) menuTrigger.current?.focus();
  }
  useLayoutEffect(() => {
    if (!menu) return;
    menuEl.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
    function outside(e: Event) {
      if (
        !menuEl.current?.contains(e.target as Node) &&
        !menuTrigger.current?.contains(e.target as Node)
      )
        closeMenu();
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    const dismiss = () => closeMenu();
    window.addEventListener("resize", dismiss);
    scroll.current?.addEventListener("scroll", dismiss);
    const pane = scroll.current;
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", dismiss);
      pane?.removeEventListener("scroll", dismiss);
    };
  }, [menu]);
  function openMenu(col: Column, trigger: HTMLElement) {
    if (menu?.id === col.id) {
      closeMenu();
      return;
    }
    menuTrigger.current = trigger;
    const bounds = trigger.getBoundingClientRect();
    setMenu({
      id: col.id,
      left: Math.max(6, Math.min(window.innerWidth - 226, bounds.left)),
      top: Math.max(6, Math.min(window.innerHeight - 330, bounds.bottom + 3)),
    });
  }
  function autoFit(c: Column) {
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    context.font = "14px " + getComputedStyle(scroll.current!).fontFamily;
    const values = Array.from(
      scroll.current!.querySelectorAll<HTMLElement>('tbody [data-column="' + c.id + '"]'),
      (cell) => cell.querySelector("input")?.value || cell.textContent || ""
    );
    change(
      patchColumn(layout, c.id, {
        width: Math.ceil(
          values.reduce(
            (w, v) => Math.max(w, context.measureText(v).width + (c.id === "item" ? 40 : 24)),
            Math.max(context.measureText(name(c)).width + 46, c.id === "quantity" ? 104 : 0)
          )
        ),
      })
    );
  }
  function toggle(line: string, range = false) {
    const start = p.lines.findIndex((l) => l.id === anchor.current),
      end = p.lines.findIndex((l) => l.id === line),
      adding = !selected.has(line);
    const rows =
      range && start >= 0
        ? p.lines.slice(Math.min(start, end), Math.max(start, end) + 1)
        : p.lines.slice(end, end + 1);
    rows.forEach((l) => (adding ? selected.add(l.id) : selected.delete(l.id)));
    if (!range || start < 0) anchor.current = line;
    p.onSelection?.(p.lines.filter((l) => selected.has(l.id)).map((l) => l.id));
  }
  function focusCell(row: number, col: number, edit = false) {
    const cell =
      scroll.current?.querySelector<HTMLTableElement>("table")?.tBodies[0]?.rows[row]?.cells[col];
    if (!cell) return;
    const input = edit
      ? cell.querySelector<HTMLInputElement>("input:not(:disabled):not([type=checkbox])")
      : null;
    (input || cell).focus();
    if (input) input.select();
    cell.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function keydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || e.altKey) return;
    const target = e.target as HTMLElement,
      cell = target.closest<HTMLTableCellElement>("[data-grid-cell]");
    if (!cell) return;
    if (target.matches("input:not([type=checkbox])")) {
      const key = shortcutKey(e);
      const action =
        key === p.checkoutShortcuts.hold
          ? "hold"
          : key === p.checkoutShortcuts.pay || key === p.checkoutShortcuts.payAlt
          ? "pay"
          : null;
      if (action) {
        e.preventDefault();
        e.stopPropagation();
        cell.focus();
        // Let the blur commit update the cart before holding or charging it.
        requestAnimationFrame(() => {
          const next = latest.current;
          if (!next.busy && !next.dialogOpen && next.lines.length && next.allowed?.[action] !== false)
            next.onAction(action);
        });
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) return;
    const ri =
        cell.parentElement instanceof HTMLTableRowElement ? cell.parentElement.sectionRowIndex : -1,
      ci = cell.cellIndex;
    const row = p.lines[ri];
    if (!row) return;
    const editing = target.matches("input:not([type=checkbox])");
    if (e.key === "Tab") {
      const fields = Array.from(
        scroll.current?.querySelectorAll<HTMLInputElement>(
          "tbody input:not(:disabled):not([type=checkbox])"
        ) || []
      );
      const direction = e.shiftKey ? -1 : 1;
      const from = fields.indexOf(target as HTMLInputElement);
      const next =
        from >= 0
          ? fields[from + direction]
          : (e.shiftKey ? fields.slice().reverse() : fields).find(
              (el) =>
                el.closest("td") === cell ||
                !!(
                  cell.compareDocumentPosition(el) &
                  (direction > 0 ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING)
                )
            );
      if (next) {
        e.preventDefault();
        next.focus();
        next.select();
      }
      return;
    }
    if (editing) {
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const input = target as HTMLInputElement;
        if (e.key === "Escape") input.value = input.dataset.original || "";
        cell.focus();
      }
      return;
    }
    if (target.tagName === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;
    const nav: Record<string, [number, number]> = {
      ArrowLeft: [ri, ci - dir],
      ArrowRight: [ri, ci + dir],
      ArrowDown: [ri + 1, ci],
      ArrowUp: [ri - 1, ci],
      Home: [ri, 0],
      End: [ri, columnIds.length - 1],
    };
    if (nav[e.key]) {
      e.preventDefault();
      const [r, c] = nav[e.key];
      focusCell(
        Math.max(0, Math.min(p.lines.length - 1, r)),
        Math.max(0, Math.min(columnIds.length - 1, c))
      );
      return;
    }
    if (e.key === " ") {
      if (target.matches("input[type=checkbox]")) return;
      e.preventDefault();
      toggle(row.id, e.shiftKey);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (ci === 0) toggle(row.id);
      else if (cell.querySelector("input:not(:disabled)")) focusCell(ri, ci, true);
      else p.onInspect?.(row.id);
      return;
    }
    if (!row.locked && !p.busy && ["Delete", "+", "=", "-"].includes(e.key)) {
      e.preventDefault();
      p.onQuantity(row.id, e.key === "Delete" ? 0 : Math.max(0, row.qty + (e.key === "-" ? -1 : 1)));
      if (e.key === "Delete")
        requestAnimationFrame(() => focusCell(Math.min(ri, p.lines.length - 2), ci));
    }
  }
  const prevLines = useRef(p.lines.map((row) => ({ id: row.id, qty: row.qty })));
  const [recent, setRecent] = useState("");
  useEffect(() => {
    const before = new Map(prevLines.current.map((r) => [r.id, r.qty]));
    const added = p.lines.find((r) => !before.has(r.id) || r.qty > (before.get(r.id) || 0));
    prevLines.current = p.lines.map((r) => ({ id: r.id, qty: r.qty }));
    if (added) {
      setRecent(added.id);
      scroll.current
        ?.querySelector('tr[data-line="' + CSS.escape(added.id) + '"]')
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [p.lines]);
  useEffect(() => {
    if (recent) {
      const id = setTimeout(() => setRecent(""), 800);
      return () => clearTimeout(id);
    }
  }, [recent]);
  const blocked = (line: ShellLine) => !!p.busy || !!line.locked;
  function renderCell(line: ShellLine, c: Column, index: number) {
    const product = products.get(line.product || ""),
      label = name(c) + " · " + line.title;
    const custom = line.customFields?.[c.id] ?? "";
    if (c.type)
      return (
        <span class={"dynamic-cart-inline-wrap " + (c.type === "number" ? "is-numeric" : "is-text")}>
          <CellInput
            className="dynamic-cart-inline"
            numeric={c.type === "number"}
            disabled={!p.onCustomField || !!p.busy}
            label={label}
            value={custom}
            onCommit={(value) => p.onCustomField?.(line.id, c.id, value)}
          />
        </span>
      );
    switch (c.id) {
      case "line":
        return <span class="dynamic-cart-line-index">{String(index + 1).padStart(2, "0")}</span>;
      case "item":
        return (
          <button
            tabIndex={-1}
            class={"dynamic-cart-item" + (showItemQuantity ? " has-summary" : "")}
            title={line.title}
            aria-label={t("Inspect", "تفاصيل") + " " + line.title}
            onClick={() => p.onInspect?.(line.id)}
          >
            <span class="dynamic-cart-item-mark" />
            <strong>{line.title}</strong>
            <span class="dynamic-cart-item-unit">{line.uom}</span>
            {showItemQuantity && <small class="item-quantity-summary" dir="auto">
              <bdi>{line.qty} {line.uom}</bdi>{showItemPrice && <> × <bdi>{format(line.rate)}</bdi></>}
            </small>}
          </button>
        );
      case "code":
        return (
          <span class="dynamic-cart-code" dir="ltr">
            {line.itemCode || product?.item_code || line.product || "—"}
          </span>
        );
      case "barcode":
        return (
          <span class="dynamic-cart-barcode" dir="ltr">
            {line.barcode || "—"}
          </span>
        );
      case "unit":
        return <span class="dynamic-cart-unit">{line.uom || "—"}</span>;
      case "quantity":
        return (
          <div class="dynamic-cart-quantity">
            <button
              tabIndex={-1}
              disabled={blocked(line)}
              onClick={() => p.onQuantity(line.id, Math.max(0, line.qty - 1))}
              aria-label={t("Decrease", "تقليل") + " " + line.title}
            >
              <Icon name="minus" size={12} />
            </button>
            <CellInput
              numeric
              min={0}
              whole={line.whole}
              label={t("Quantity of", "كمية") + " " + line.title}
              disabled={blocked(line)}
              value={line.qty}
              onCommit={(value) => p.onQuantity(line.id, Number(value))}
            />
            <button
              tabIndex={-1}
              disabled={blocked(line)}
              onClick={() => p.onQuantity(line.id, line.qty + 1)}
              aria-label={t("Increase", "زيادة") + " " + line.title}
            >
              <Icon name="plus" size={12} />
            </button>
          </div>
        );
      case "price":
        return (
          <span class="dynamic-cart-money" dir="ltr">
            {format(line.rate)}
          </span>
        );
      case "discount":
        return <span class="dynamic-cart-money">{line.discountPercent || 0}%</span>;
      case "savings":
        return (
          <span class="dynamic-cart-money is-muted" dir="ltr">
            {format(Math.max(0, line.rate * line.qty - line.amount))}
          </span>
        );
      case "total":
        return (
          <strong class="dynamic-cart-total" dir="ltr">
            {format(line.amount)}
          </strong>
        );
      case "stock":
        return (
          <span
            class={
              "dynamic-cart-stock " + (product?.stock != null && product.stock <= 10 ? "is-low" : "")
            }
          >
            {product?.stock != null && <span />}
            {product?.stock ?? "—"}
          </span>
        );
      case "category":
        return (
          <span class="dynamic-cart-category">
            {product?.category_title || cats.get(product?.product_category || "") || "—"}
          </span>
        );
    }
  }
  function cellProps(line: ShellLine, id: string) {
    const active = focusedLine === line.id && focusedColumn === id;
    return {
      "data-grid-cell": true,
      "data-column": id,
      role: "gridcell" as const,
      tabIndex: active ? 0 : -1,
      onFocus: () => setCursor({ line: line.id, column: id }),
      onPointerDown: (e: PointerEvent) => {
        if (!(e.target as HTMLElement).closest("button,input"))
          (e.currentTarget as HTMLElement).focus({ preventScroll: true });
      },
    };
  }
  const menuColumn = cols.find((c) => c.id === menu?.id),
    index = cols.findIndex((c) => c.id === menu?.id);
  function command(icon: IconName, label: string, fn: () => void, disabled = false) {
    return (
      <button
        role="menuitem"
        disabled={disabled}
        onClick={() => {
          closeMenu(true);
          fn();
        }}
      >
        <Icon name={icon} size={15} />
        {label}
      </button>
    );
  }
  return (
    <div
      ref={scroll}
      class={
        "cart-scroll dynamic-cart " +
        (resize ? "is-resizing-column " : "") +
        (layout.locked ? "is-layout-locked" : "")
      }
      style={{ "--register-row": heightFor(p.preferences) + "px" }}
      onKeyDown={keydown}
    >
      <table
        class="cart-table dynamic-cart-table"
        role="grid"
        aria-multiselectable="true"
        aria-label={t("Current order items", "أصناف الفاتورة الحالية")}
        style={{ minWidth, width: Math.max(viewport, minWidth) }}
      >
        <colgroup>
          <col style={{ width: 30 }} />
          {cols.map((c, i) => (
            <col key={c.id} style={{ width: widths[i] }} />
          ))}
          <col style={{ width: 66 }} />
        </colgroup>
        <thead>
          <tr>
            <th class="dynamic-cart-selection-head" aria-label={t("Select rows", "تحديد الصفوف")}>
              <label class="dynamic-cart-check">
                <input
                  type="checkbox"
                  ref={selectAll}
                  checked={all}
                  disabled={!p.lines.length}
                  aria-label={t("Select all rows", "تحديد كل الصفوف")}
                  onChange={() => p.onSelection?.(all ? [] : p.lines.map((l) => l.id))}
                />
                <span />
              </label>
            </th>
            {cols.map((c) => (
              <th
                key={c.id}
                class={"dynamic-cart-head " + (offsets.has(c.id) ? "is-pinned-cell" : "")}
                data-column={c.id}
                data-pin={c.pin || undefined}
                style={styleFor(c)}
                aria-label={name(c)}
                onDragOver={(e) => {
                  if (drag && cols.find((col) => col.id === drag)?.pin === c.pin) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  change(reorder(layout, drag, c.id));
                  setDrag("");
                }}
              >
                <div
                  class="dynamic-cart-heading"
                  style={{
                    justifyContent:
                      c.align === "end" ? "flex-end" : c.align === "center" ? "center" : "flex-start",
                  }}
                >
                  <button
                    class="dynamic-cart-grip"
                    draggable={!layout.locked}
                    aria-label={t("Reorder column", "ترتيب عمود") + " " + name(c)}
                    onClick={(e) => openMenu(c, e.currentTarget)}
                    onDragStart={(e) => {
                      e.dataTransfer?.setData("text/plain", c.id);
                      setDrag(c.id);
                    }}
                    onDragEnd={() => setDrag("")}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                        e.preventDefault();
                        move(c, dir * (e.key === "ArrowLeft" ? -1 : 1));
                      }
                    }}
                  >
                    <Icon name={c.pin ? "pin" : "grip"} size={12}/>
                  </button>
                  <span class="dynamic-cart-heading-label" title={name(c)}>
                    {c.id === "discount"
                      ? t("Disc.%", "خصم ٪")
                      : c.id === "price"
                      ? t("Price", "السعر")
                      : name(c)}
                  </span>
                  <button
                    class="dynamic-cart-column-menu-button"
                    aria-haspopup="menu"
                    aria-label={t("Options for column", "خيارات عمود") + " " + name(c)}
                    onClick={(e) => openMenu(c, e.currentTarget)}
                  >
                    <Icon name="chevronDown" size={10} />
                  </button>
                </div>
                <span
                  class="dynamic-cart-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t("Resize column", "تغيير عرض عمود") + " " + name(c)}
                  aria-valuemin={c.min}
                  aria-valuemax={c.max}
                  aria-valuenow={resize?.id === c.id ? resize.width : c.width}
                  aria-disabled={layout.locked}
                  tabIndex={layout.locked ? -1 : 0}
                  onPointerDown={(e) => {
                    if (layout.locked || e.button !== 0) return;
                    e.preventDefault();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setResize({ id: c.id, start: e.clientX, original: c.width, width: c.width });
                  }}
                  onPointerMove={(e) => {
                    if (resize?.id === c.id)
                      setResize({
                        ...resize,
                        width: Math.min(
                          c.max,
                          Math.max(c.min, Math.round(resize.original + (e.clientX - resize.start) * dir))
                        ),
                      });
                  }}
                  onPointerCancel={() => setResize(null)}
                  onPointerUp={(e) => {
                    if (resize?.id === c.id) {
                      change(
                        patchColumn(layout, c.id, {
                          width: resize.original + (e.clientX - resize.start) * dir,
                        })
                      );
                      setResize(null);
                    }
                  }}
                  onDblClick={() => autoFit(c)}
                  onKeyDown={(e) => {
                    const next =
                      e.key === "Home"
                        ? c.min
                        : e.key === "End"
                        ? c.max
                        : e.key === "ArrowLeft" || e.key === "ArrowRight"
                        ? c.width + (e.key === "ArrowRight" ? 1 : -1) * dir * (e.shiftKey ? 16 : 8)
                        : undefined;
                    if (next !== undefined) {
                      e.preventDefault();
                      change(patchColumn(layout, c.id, { width: next }));
                    }
                  }}
                />
              </th>
            ))}
            <th class="dynamic-cart-actions-head">
              <button
                class="dynamic-cart-add-column"
                aria-label={t("Add or configure columns", "إضافة الأعمدة وتخصيصها")}
                onClick={openStudio}
              >
                <Icon name="plus" size={14} />
                <Icon name="columns" size={14} />
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          {p.lines.map((line, index) => (
            <tr
              key={line.id}
              data-line={line.id}
              aria-selected={selected.has(line.id)}
              class={
                "dynamic-cart-row " +
                (selected.has(line.id) ? "is-selected " : "") +
                (focusedLine === line.id ? "is-active-row " : "") +
                (p.inspectedId === line.id ? "is-expanded " : "") +
                (recent === line.id ? "is-recent" : "")
              }
            >
              <td {...cellProps(line, "selection")} class="dynamic-cart-selection">
                <label class="dynamic-cart-check">
                  <input
                    type="checkbox"
                    tabIndex={-1}
                    aria-label={t("Select", "تحديد") + " " + line.title}
                    checked={selected.has(line.id)}
                    onClick={(e) => toggle(line.id, e.shiftKey)}
                  />
                  <span />
                </label>
              </td>
              {cols.map((c) => (
                <td
                  key={c.id}
                  {...cellProps(line, c.id)}
                  style={styleFor(c)}
                  data-pin={c.pin || undefined}
                  class={
                    (offsets.has(c.id) ? "is-pinned-cell " : "") +
                    (c.type ? "dynamic-cart-custom-cell " : "") +
                    (focusedLine === line.id && focusedColumn === c.id ? "is-active-cell" : "")
                  }
                >
                  {renderCell(line, c, index)}
                </td>
              ))}
              <td {...cellProps(line, "actions")} class="dynamic-cart-actions">
                <div>
                  <button
                    class="dynamic-cart-remove"
                    tabIndex={-1}
                    disabled={blocked(line)}
                    aria-label={t("Remove", "حذف") + " " + line.title}
                    onClick={() => p.onQuantity(line.id, 0)}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                  <button
                    class="dynamic-cart-detail-button"
                    tabIndex={-1}
                    aria-label={t("Details for", "تفاصيل") + " " + line.title}
                    onClick={() => p.onInspect?.(line.id)}
                  >
                    <Icon name="more" size={16} />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!p.lines.length && (
        <div class="dynamic-cart-empty">
          <div class="empty-scanner"><Icon name="barcode" size={44} /></div>
          <h3>{t("Ready for the next item", "جاهز لإضافة الأصناف")}</h3>
          <p>{t("Scan a barcode or search by name to start this order.", "امسح باركود أو ابحث باسم الصنف لبدء الفاتورة.")}</p>
          <button type="button" class="empty-search" onClick={focusSearch}>
            <Icon name="search" size={16} />
            {t("Search products", "البحث عن صنف")} <kbd>{p.checkoutShortcuts.search}</kbd>
          </button>
        </div>
      )}
      {menu && menuColumn && (
        <div
          ref={menuEl}
          class="dynamic-cart-column-menu"
          role="menu"
          aria-label={name(menuColumn)}
          style={{
            top: menu.top,
            left: menu.left,
            maxHeight: Math.max(120, window.innerHeight - menu.top - 8),
            overflowY: "auto",
          }}
          onKeyDown={(e) => {
            if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
            e.preventDefault();
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")
            );
            const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
            buttons[
              e.key === "Home"
                ? 0
                : e.key === "End"
                ? buttons.length - 1
                : (current + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length
            ]?.focus();
          }}
        >
          <div class="dynamic-cart-menu-title">
            {name(menuColumn)}
            <small>{layout.locked ? t("Locked", "مقفل") : t("Column", "عمود")}</small>
          </div>
          {command(
            "pin",
            t("Pin to start", "تثبيت في البداية"),
            () => change(patchColumn(layout, menuColumn.id, { pin: "start" })),
            layout.locked || menuColumn.pin === "start"
          )}
          {command(
            "pin",
            t("Pin to end", "تثبيت في النهاية"),
            () => change(patchColumn(layout, menuColumn.id, { pin: "end" })),
            layout.locked || menuColumn.pin === "end"
          )}
          {menuColumn.pin &&
            command(
              "x",
              t("Unpin column", "إلغاء تثبيت العمود"),
              () => change(patchColumn(layout, menuColumn.id, { pin: null })),
              layout.locked
            )}
          {command(
            "sliders",
            t("Fit to content", "ملاءمة المحتوى"),
            () => autoFit(menuColumn),
            layout.locked
          )}
          {command(
            "minus",
            t("Hide column", "إخفاء العمود"),
            () => change(patchColumn(layout, menuColumn.id, { visible: false })),
            layout.locked || cols.length === 1
          )}
          {command(
            "chevronLeft",
            t("Move left", "نقل لليسار"),
            () => move(menuColumn, -dir),
            layout.locked || cols[index - dir]?.pin !== menuColumn.pin
          )}
          {command(
            "chevronRight",
            t("Move right", "نقل لليمين"),
            () => move(menuColumn, dir),
            layout.locked || cols[index + dir]?.pin !== menuColumn.pin
          )}
          <div class="dynamic-cart-menu-separator" />
          {command(
            "shield",
            layout.locked ? t("Unlock layout", "فتح القفل") : t("Lock layout", "قفل التخطيط"),
            () => change({ ...layout, locked: !layout.locked })
          )}
          {command("columns", t("Layout studio", "استوديو التخطيط"), openStudio)}
        </div>
      )}
    </div>
  );
}
