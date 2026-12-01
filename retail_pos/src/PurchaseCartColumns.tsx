import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type IconName } from "./Icon";
import {
  ordered,
  patchColumn,
  reorder,
  type CartLayout,
  type Column,
} from "./cartLayout";
import { readJSON, writeJSON } from "./register";
import type { Translate } from "./SecondaryShared";
import "./purchase-cart-columns.css";

const definitions = [
  ["index", "#", "#", 48, 48],
  ["item", "Item", "الصنف", 210, 100],
  ["barcode", "Barcode", "الباركود", 128, 60],
  ["qty", "Quantity", "الكمية", 108, 94],
  ["rate", "Unit cost", "تكلفة الوحدة", 95, 78],
  ["total", "Total", "الإجمالي", 86, 60],
  ["code", "Item code", "رمز الصنف", 128, 60],
  ["unit", "Unit", "الوحدة", 70, 55],
] as const;

const required = (id: string) => ["item", "qty", "rate"].includes(id);

function defaults(buying: boolean): CartLayout {
  const columns: Column[] = definitions
    .filter(([id]) => buying || (id !== "rate" && id !== "total"))
    .map(([id, en, ar, width, min]) => ({
      id,
      en,
      ar,
      width,
      min,
      max: 600,
      align: "start",
      pin: null,
      visible: id !== "code" && id !== "unit",
    }));
  return { preset: "retail", locked: false, columns };
}

type SavedColumn = Pick<Column, "id" | "width" | "visible" | "pin">;
type Resize = { id: string; start: number; width: number };

export function usePurchaseColumns(buying: boolean, t: Translate, readOnly = false) {
  const user = document.getElementById("app")?.dataset.user || "";
  const key =
    "rms-retail:" +
    user +
    ":purchase-columns:v1:" +
    (buying ? "invoice" : "request");
  const [layout, setLayout] = useState(() => {
    const initial = defaults(buying);
    const saved = readJSON<
      SavedColumn[] | { columns: SavedColumn[]; locked: boolean }
    >("localStorage", key);
    const rows = Array.isArray(saved) ? saved : saved?.columns;
    if (!Array.isArray(rows)) return initial;
    const base = new Map(initial.columns.map((column) => [column.id, column]));
    const restored = rows.flatMap((row) => {
      const column = base.get(row?.id);
      if (!column) return [];
      base.delete(column.id);
      return [
        {
          ...column,
          visible: required(column.id) || row.visible === true,
          width: Number.isFinite(row.width)
            ? Math.max(column.min, Math.min(column.max, row.width))
            : column.width,
          pin: row.pin === "start" || row.pin === "end" ? row.pin : null,
        },
      ];
    });
    return {
      ...initial,
      locked: !Array.isArray(saved) && saved?.locked === true,
      columns: [...restored, ...base.values()],
    };
  });
  function save(next: CartLayout) {
    if (next === layout) return;
    setLayout(next);
    writeJSON("localStorage", key, {
      locked: next.locked,
      columns: next.columns.map(({ id, visible, width, pin }) => ({
        id,
        visible,
        width,
        pin,
      })),
    });
  }

  const scroll = useRef<HTMLDivElement>(null);
  const menuElement = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [viewport, setViewport] = useState(0);
  const [drag, setDrag] = useState("");
  const [resize, setResize] = useState<Resize | null>(null);
  const [menu, setMenu] = useState<{
    id: string;
    left: number;
    top: number;
  } | null>(null);
  const columns = ordered(layout).filter((column) => column.visible);
  const direction = t("ltr", "rtl") === "rtl" ? -1 : 1;
  const label = (column: Column) => t(column.en, column.ar);
  const widths = columns.map((column) =>
    resize?.id === column.id ? resize.width : column.width,
  );
  const actionsWidth = readOnly ? 0 : 44;
  const minWidth = widths.reduce((sum, width) => sum + width, actionsWidth);
  widths[columns.findIndex((column) => column.id === "item")] += Math.max(
    0,
    viewport - minWidth,
  );

  const offsets = new Map<string, number>();
  const pinnedWidth = columns.reduce(
    (sum, column, index) => sum + (column.pin ? widths[index] : 0),
    0,
  );
  if (minWidth <= viewport || pinnedWidth < viewport - 120) {
    let start = 0,
      end = actionsWidth;
    columns.forEach((column, index) => {
      if (column.pin !== "start") return;
      offsets.set(column.id, start);
      start += widths[index];
    });
    for (let index = columns.length - 1; index >= 0; index--) {
      const column = columns[index];
      if (column.pin !== "end") continue;
      offsets.set(column.id, end);
      end += widths[index];
    }
  }
  function cellProps(column: Column) {
    const offset = offsets.get(column.id);
    return {
      "data-column": column.id,
      "data-pinned": offset === undefined ? undefined : column.pin,
      style:
        offset === undefined
          ? undefined
          : {
              [column.pin === "start" ? "insetInlineStart" : "insetInlineEnd"]:
                offset + "px",
            },
    };
  }

  useLayoutEffect(() => {
    const pane = scroll.current!;
    const update = () => setViewport(pane.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  function closeMenu(restore = false) {
    setMenu(null);
    if (restore) trigger.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!menu) return;
    menuElement.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus({ preventScroll: true });
    function outside(event: Event) {
      const target = event.target as Node;
      if (
        !menuElement.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        closeMenu();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    }
    const pane = scroll.current;
    const dismiss = () => closeMenu();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", dismiss);
    pane?.addEventListener("scroll", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", dismiss);
      pane?.removeEventListener("scroll", dismiss);
    };
  }, [menu]);

  function openMenu(column: Column, button: HTMLButtonElement) {
    if (menu?.id === column.id && trigger.current === button)
      return closeMenu();
    trigger.current = button;
    const bounds = button.getBoundingClientRect();
    setMenu({
      id: column.id,
      left: Math.max(
        6,
        Math.min(
          window.innerWidth - 230,
          direction === 1 ? bounds.left : bounds.right - 224,
        ),
      ),
      top: Math.max(6, Math.min(window.innerHeight - 300, bounds.bottom + 3)),
    });
  }
  function neighbor(column: Column, step: number) {
    return columns[columns.indexOf(column) + step];
  }
  function move(column: Column, step: number) {
    const target = neighbor(column, step);
    if (target) save(reorder(layout, column.id, target.id));
  }
  function fit(column: Column) {
    const pane = scroll.current!;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    context.font = "700 14px " + getComputedStyle(pane).fontFamily;
    const cells = pane.querySelectorAll<HTMLElement>(
      'tbody [data-column="' + column.id + '"]',
    );
    let width = context.measureText(label(column)).width + 50;
    for (const cell of cells) {
      const value =
        cell.querySelector("input")?.value || cell.textContent || "";
      width = Math.max(
        width,
        context.measureText(value).width + (column.id === "qty" ? 60 : 24),
      );
    }
    save(patchColumn(layout, column.id, { width: Math.ceil(width) }));
  }

  function header(column: Column) {
    if (readOnly) {
      return <th key={column.id} scope="col" {...cellProps(column)}>{label(column)}</th>;
    }
    const name = label(column);
    const activeWidth = resize?.id === column.id ? resize.width : column.width;
    return (
      <th
        key={column.id}
        {...cellProps(column)}
        class={
          "dynamic-cart-head" + (drag === column.id ? " is-drag-source" : "")
        }
        scope="col"
        aria-label={name}
        onDragOver={(event) => {
          if (
            drag &&
            columns.find((candidate) => candidate.id === drag)?.pin ===
              column.pin
          )
            event.preventDefault();
        }}
        onDrop={(event) => {
          if (!drag) return;
          event.preventDefault();
          save(reorder(layout, drag, column.id));
          setDrag("");
        }}
      >
        <div class="dynamic-cart-heading">
          <button
            type="button"
            class="dynamic-cart-grip"
            draggable={!layout.locked}
            aria-label={t("Reorder column", "ترتيب عمود") + " " + name}
            onClick={(event) => openMenu(column, event.currentTarget)}
            onDragStart={(event) => {
              event.dataTransfer?.setData("text/plain", column.id);
              setDrag(column.id);
            }}
            onDragEnd={() => setDrag("")}
            onKeyDown={(event) => {
              if (
                layout.locked ||
                !["ArrowLeft", "ArrowRight"].includes(event.key)
              )
                return;
              event.preventDefault();
              move(column, direction * (event.key === "ArrowLeft" ? -1 : 1));
            }}
          >
            <Icon name={column.pin ? "pin" : "grip"} size={12} />
          </button>
          <span class="dynamic-cart-heading-label" title={name}>
            {name}
          </span>
          <button
            type="button"
            class="dynamic-cart-column-menu-button"
            aria-haspopup="menu"
            aria-label={t("Options for column", "خيارات عمود") + " " + name}
            onClick={(event) => openMenu(column, event.currentTarget)}
          >
            <Icon name="chevronDown" size={10} />
          </button>
        </div>
        <span
          class="dynamic-cart-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("Resize column", "تغيير عرض عمود") + " " + name}
          aria-valuemin={column.min}
          aria-valuemax={column.max}
          aria-valuenow={activeWidth}
          aria-disabled={layout.locked}
          tabIndex={layout.locked ? -1 : 0}
          onPointerDown={(event) => {
            if (layout.locked || event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            setResize({
              id: column.id,
              start: event.clientX,
              width: column.width,
            });
          }}
          onPointerMove={(event) => {
            if (resize?.id !== column.id) return;
            const width =
              column.width + (event.clientX - resize.start) * direction;
            setResize({
              ...resize,
              width: Math.max(column.min, Math.min(column.max, width)),
            });
          }}
          onPointerUp={(event) => {
            if (resize?.id !== column.id) return;
            save(
              patchColumn(layout, column.id, {
                width:
                  column.width + (event.clientX - resize.start) * direction,
              }),
            );
            setResize(null);
          }}
          onPointerCancel={() => setResize(null)}
          onDblClick={() => {
            if (!layout.locked) fit(column);
          }}
          onKeyDown={(event) => {
            if (layout.locked) return;
            const changes: Record<string, number> = {
              Home: column.min,
              End: column.max,
              ArrowLeft: column.width - direction * (event.shiftKey ? 16 : 8),
              ArrowRight: column.width + direction * (event.shiftKey ? 16 : 8),
            };
            if (!Object.hasOwn(changes, event.key)) return;
            event.preventDefault();
            save(patchColumn(layout, column.id, { width: changes[event.key] }));
          }}
        />
      </th>
    );
  }

  const active = columns.find((column) => column.id === menu?.id);
  function command(
    icon: IconName,
    text: string,
    action: () => void,
    disabled = false,
  ) {
    return (
      <button
        key={text}
        type="button"
        role="menuitem"
        disabled={disabled}
        onClick={() => {
          closeMenu(true);
          action();
        }}
      >
        <Icon name={icon} size={15} />
        {text}
      </button>
    );
  }
  const options = menu && active && (
    <div
      ref={menuElement}
      class="dynamic-cart-column-menu pr-column-menu"
      role="menu"
      aria-label={label(active)}
      style={{
        top: menu.top,
        left: menu.left,
        maxHeight: window.innerHeight - menu.top - 8,
      }}
      onKeyDown={(event) => {
        const keys = ["Home", "End", "ArrowUp", "ArrowDown"];
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            "button:not(:disabled)",
          ),
        );
        const index = buttons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : (index +
                  (event.key === "ArrowDown" ? 1 : -1) +
                  buttons.length) %
                buttons.length;
        buttons[next]?.focus();
      }}
    >
      <div class="dynamic-cart-menu-title">{label(active)}</div>
      {command(
        "chevronLeft",
        t("Move left", "نقل لليسار"),
        () => move(active, -direction),
        layout.locked || neighbor(active, -direction)?.pin !== active.pin,
      )}
      {command(
        "chevronRight",
        t("Move right", "نقل لليمين"),
        () => move(active, direction),
        layout.locked || neighbor(active, direction)?.pin !== active.pin,
      )}
      {command(
        "sliders",
        t("Fit to content", "ملاءمة المحتوى"),
        () => fit(active),
        layout.locked,
      )}
      {command(
        "pin",
        t("Pin to start", "تثبيت في البداية"),
        () => save(patchColumn(layout, active.id, { pin: "start" })),
        layout.locked || active.pin === "start",
      )}
      {command(
        "pin",
        t("Pin to end", "تثبيت في النهاية"),
        () => save(patchColumn(layout, active.id, { pin: "end" })),
        layout.locked || active.pin === "end",
      )}
      {active.pin &&
        command(
          "x",
          t("Unpin column", "إلغاء تثبيت العمود"),
          () => save(patchColumn(layout, active.id, { pin: null })),
          layout.locked,
        )}
      {!required(active.id) &&
        command(
          "minus",
          t("Hide column", "إخفاء العمود"),
          () => save(patchColumn(layout, active.id, { visible: false })),
          layout.locked,
        )}
      {layout.columns
        .filter((column) => !column.visible)
        .map((column) =>
          command(
            "plus",
            t("Show", "إظهار") + " " + label(column),
            () => save(patchColumn(layout, column.id, { visible: true })),
            layout.locked,
          ),
        )}
      <div class="dynamic-cart-menu-separator" />
      {command(
        "shield",
        layout.locked
          ? t("Unlock layout", "فتح القفل")
          : t("Lock layout", "قفل التخطيط"),
        () => save({ ...layout, locked: !layout.locked }),
      )}
      {command(
        "columns",
        t("Reset columns", "إعادة ضبط الأعمدة"),
        () => save(defaults(buying)),
        layout.locked,
      )}
    </div>
  );
  return {
    columns,
    widths,
    width: Math.max(viewport, minWidth),
    scroll,
    cellProps,
    header,
    options,
    menuOpen: !!menu,
  };
}
