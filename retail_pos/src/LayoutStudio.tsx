import { shortcutKey } from "./shortcuts";
import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "./Icon";
import type { ShellProps } from "./Shell";
import {
  customColumn,
  heightFor,
  layoutFor,
  ordered,
  patchColumn,
  presetLayout,
  reorder,
  withLayout,
  type CartLayout,
  type CustomType,
  type Pin,
} from "./cartLayout";

export function RowHeight({
  value,
  onChange,
  lang,
  disabled = false,
  preview = false,
}: {
  value: number;
  onChange(value: number): void;
  lang: "en" | "ar";
  disabled?: boolean;
  preview?: boolean;
}) {
  const id = useId(),
    t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const steps = [
    [24, t("Ultra dense", "مضغوط جدًا")],
    [32, t("Standard", "قياسي")],
    [44, t("Touch", "للمس")],
  ] as const;
  return (
    <section
      class={"row-height-control " + (disabled ? "is-disabled" : "")}
      style={{ "--rh-progress": ((value - 24) / 24) * 100 + "%", "--rh-height": value + "px" }}
    >
      <div class="rh-heading">
        <label for={id}>{t("Row height", "ارتفاع الصف")}</label>
        <output class="rh-value" for={id} dir="ltr">
          <strong>{value}</strong>
          <span>px</span>
        </output>
      </div>
      <div class="rh-scale" dir="ltr">
        <div class="rh-range-wrap">
          <input
            class="rh-range"
            id={id}
            type="range"
            min={24}
            max={48}
            value={value}
            disabled={disabled}
            aria-valuetext={value + " px"}
            onInput={(e) => onChange(+e.currentTarget.value)}
          />
          <div class="rh-track-marks" aria-hidden="true">
            {steps.map(([n]) => (
              <span
                key={n}
                class={"rh-track-dot " + (value === n ? "is-current" : "")}
                style={{ left: ((n - 24) / 24) * 100 + "%" }}
              />
            ))}
          </div>
        </div>
        <div class="rh-presets">
          {steps.map(([n, label], i) => (
            <button
              key={n}
              type="button"
              class={"rh-preset " + (value === n ? "is-current " : "") + (i === 0 ? "is-first" : "")}
              style={{ left: ((n - 24) / 24) * 100 + "%" }}
              aria-pressed={value === n}
              disabled={disabled}
              onClick={() => onChange(n)}
            >
              <span class="rh-preset-number">{n}</span>
              <span class="rh-preset-name">{label}</span>
            </button>
          ))}
        </div>
      </div>
      {disabled && (
        <p class="rh-unlock-hint">
          {t("Unlock the layout to adjust row height.", "ألغِ قفل التخطيط لتغيير ارتفاع الصف.")}
        </p>
      )}
      {preview && (
        <div class="rh-preview-section">
          <div class="rh-preview-heading">
            <span>{t("Live preview", "معاينة مباشرة")}</span>
            <span dir="ltr">3 × {value} px</span>
          </div>
          <div class="rh-preview">
            {["Item", "Quantity", "Total"].map((label, i) => (
              <div class="rh-preview-row" key={label} style={{ height: value }}>
                <span class="rh-preview-index">0{i + 1}</span>
                <span class="rh-preview-name">{t(label, ["الصنف", "الكمية", "الإجمالي"][i])}</span>
                <span class="rh-preview-total">—</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export function LayoutStudio({ p, onClose }: { p: ShellProps; onClose(): void }) {
  const t = (en: string, ar: string) => (p.lang === "ar" ? ar : en);
  const prefs = p.preferences,
    layout = layoutFor(prefs),
    cols = ordered(layout),
    visible = cols.filter((c) => c.visible),
    available = cols.filter((c) => !c.visible);
  const saved = prefs.savedViews || [],
    locked = layout.locked,
    height = heightFor(prefs);
  const [field, setField] = useState(""),
    [kind, setKind] = useState<CustomType>("text"),
    [name, setName] = useState(""),
    [feedback, status] = useState("");
  const dragging = useRef(""),
    panel = useRef<HTMLElement>(null),
    close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const previous = document.activeElement;
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    function trap(e: KeyboardEvent) {
      if (shortcutKey(e) === p.checkoutShortcuts.close) {
        e.preventDefault();
        e.stopPropagation();
        close.current();
        return;
      }
      if (e.key !== "Tab") return;
      const inputs = Array.from(
        panel.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex='0']"
        ) || []
      );
      if (!inputs.length) return;
      const ends = e.shiftKey ? [inputs[0], inputs.at(-1)!] : [inputs.at(-1)!, inputs[0]];
      if (document.activeElement === ends[0] || !panel.current?.contains(document.activeElement)) {
        e.preventDefault();
        ends[1].focus();
      }
    }
    document.addEventListener("keydown", trap, true);
    return () => {
      document.removeEventListener("keydown", trap, true);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  const change = (next: CartLayout) => p.onPreferences(withLayout(prefs, next));
  const columnName = (col: (typeof cols)[number]) => t(col.en, col.ar);
  return (
    <div
      class="column-studio-overlay"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        class={"column-studio " + (locked ? "is-layout-locked" : "")}
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="column-studio-title"
        dir={p.lang === "ar" ? "rtl" : "ltr"}
      >
        <header class="studio-header">
          <span class="studio-header-icon">
            <Icon name="columns" size={22} />
          </span>
          <div>
            <h2 id="column-studio-title">{t("Layout studio", "استوديو التخطيط")}</h2>
            <p>{t("Your register. Your rules.", "جدول البيع، على طريقتك.")}</p>
          </div>
          <button
            class="studio-icon-button"
            aria-label={t("Close layout studio", "إغلاق استوديو التخطيط")}
            onClick={onClose}
          >
            <Icon name="x" size={19} />
          </button>
        </header>
        <div class="studio-lock-bar">
          <div>
            <Icon name={locked?"locked":"unlocked"} size={17} />
            <span>
              <strong>
                {locked ? t("Layout locked", "التخطيط مقفول") : t("Layout unlocked", "التخطيط مفتوح")}
              </strong>
              <small>
                {locked
                  ? t("Unlock to change columns or views.", "افتح القفل لتغيير الأعمدة أو التخطيط.")
                  : t("Lock to keep your columns in place.", "اقفل التخطيط للحفاظ على ترتيب الأعمدة.")}
              </small>
            </span>
          </div>
          <button
            class="studio-lock-toggle"
            role="switch"
            aria-checked={locked}
            aria-label={t("Lock layout", "قفل التخطيط")}
            onClick={() => change({ ...layout, locked: !locked })}
          >
            {locked ? t("Unlock", "فتح القفل") : t("Lock", "قفل")}
          </button>
        </div>
        <div class="studio-scroll">
          <section class="studio-section">
            <div class="studio-section-heading">
              <h3>{t("Start with a layout", "ابدأ بتخطيط")}</h3>
              <span class="studio-live">
                <i />
                {t("Live", "مباشر")}
              </span>
            </div>
            <div class="studio-presets" role="group" aria-label={t("Column presets", "تخطيطات الأعمدة")}>
              {(
                [
                  ["retail", "store", "Retail", "تجزئة"],
                  ["minimal", "list", "Minimal", "مختصر"],
                  ["inventory", "package", "Inventory", "مخزون"],
                ] as const
              ).map(([preset, icon, en, ar]) => (
                <button
                  key={preset}
                  class={layout.preset === preset ? "selected" : ""}
                  disabled={locked}
                  aria-pressed={layout.preset === preset}
                  onClick={() => change(presetLayout(preset, layout))}
                >
                  <Icon name={icon} size={17} />
                  <span>{t(en, ar)}</span>
                </button>
              ))}
            </div>
            <RowHeight
              lang={p.lang}
              value={height}
              disabled={locked}
              onChange={(rowHeight) => p.onPreferences({ ...prefs, rowHeight })}
            />
          </section>
          <section class="studio-section">
            <div class="studio-section-heading">
              <h3>{t("Visible columns", "الأعمدة الظاهرة")}</h3>
              <span class="studio-count">{visible.length}</span>
            </div>
            <p class="studio-hint">
              {t(
                "Reorder within each region. Pin columns to either edge.",
                "غيّر الترتيب داخل كل مجموعة، وثبّت الأعمدة عند الأطراف."
              )}
            </p>
            <ol class="studio-column-list">
              {visible.map((col, i) => {
                const label = columnName(col);
                return (
                  <li
                    class={"studio-column " + (col.pin ? "is-pinned" : "")}
                    key={col.id}
                    onDragOver={(e) => {
                      if (!locked && cols.find((c) => c.id === dragging.current)?.pin === col.pin)
                        e.preventDefault();
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      change(reorder(layout, dragging.current, col.id));
                      dragging.current = "";
                    }}
                  >
                    <div class="studio-column-main">
                      <button
                        class="studio-grip"
                        draggable={!locked}
                        disabled={locked}
                        aria-label={t("Drag", "اسحب") + " " + label}
                        onDragStart={(e) => {
                          dragging.current = col.id;
                          e.dataTransfer?.setData("text/plain", col.id);
                        }}
                        onDragEnd={() => {
                          dragging.current = "";
                        }}
                      >
                        <Icon name="grip" size={15}/>
                      </button>
                      <span class="studio-column-name">
                        {label}
                        {col.type && <em>{col.type === "number" ? "#" : "T"}</em>}
                        {col.pin && (
                          <small class="studio-pin-badge">
                            {col.pin === "start" ? t("Start", "بداية") : t("End", "نهاية")}
                          </small>
                        )}
                      </span>
                      <button
                        class="studio-visibility"
                        disabled={locked || visible.length === 1}
                        aria-label={t("Hide", "إخفاء") + " " + label}
                        onClick={() => change(patchColumn(layout, col.id, { visible: false }))}
                      >
                        {t("Hide", "إخفاء")}
                      </button>
                    </div>
                    <div class="studio-column-controls">
                      <div class="studio-move-buttons">
                        {([-1, 1] as const).map((dir) => (
                          <button
                            key={dir}
                            class="studio-icon-button"
                            disabled={locked || visible[i + dir]?.pin !== col.pin}
                            aria-label={
                              (dir < 0 ? t("Move up", "نقل لأعلى") : t("Move down", "نقل لأسفل")) +
                              " " +
                              label
                            }
                            onClick={() => change(reorder(layout, col.id, visible[i + dir].id))}
                          >
                            <Icon name={dir < 0 ? "chevronUp" : "chevronDown"} size={14} />
                          </button>
                        ))}
                      </div>
                      <label class="studio-pin">
                        <select
                          aria-label={t("Pin", "تثبيت") + " " + label}
                          value={col.pin || ""}
                          disabled={locked}
                          onChange={(e) =>
                            change(
                              patchColumn(layout, col.id, {
                                pin: (e.currentTarget.value as Pin) || null,
                              })
                            )
                          }
                        >
                          <option value="">{t("Unpinned", "بدون تثبيت")}</option>
                          <option value="start">{t("Pin start", "ثبّت بالبداية")}</option>
                          <option value="end">{t("Pin end", "ثبّت بالنهاية")}</option>
                        </select>
                      </label>
                      <label class="studio-width">
                        <span>{t("Width", "العرض")}</span>
                        <input
                          type="number"
                          min={col.min}
                          max={col.max}
                          step="1"
                          value={col.width}
                          disabled={locked}
                          aria-label={t("Width of", "عرض عمود") + " " + label}
                          onChange={(e) => {
                            const width = e.currentTarget.valueAsNumber;
                            change(patchColumn(layout, col.id, { width }));
                            e.currentTarget.value = String(
                              Number.isFinite(width)
                                ? Math.min(col.max, Math.max(col.min, Math.round(width)))
                                : col.width
                            );
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.currentTarget.blur();
                          }}
                        />
                        <small>px</small>
                      </label>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>
          {!!available.length && (
            <section class="studio-section">
              <div class="studio-section-heading">
                <h3>{t("Available columns", "أعمدة متاحة")}</h3>
                <span class="studio-count">{available.length}</span>
              </div>
              <div class="studio-available">
                {available.map((col) => (
                  <button
                    key={col.id}
                    disabled={locked}
                    onClick={() => change(patchColumn(layout, col.id, { visible: true }))}
                    aria-label={t("Add", "إضافة عمود") + " " + columnName(col)}
                  >
                    <Icon name="plus" size={14} />
                    <span>{columnName(col)}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          <section class="studio-section">
            <div class="studio-section-heading">
              <h3>{t("Create a column", "إنشاء عمود")}</h3>
              <Icon name="sparkles" size={16} />
            </div>
            <form
              class="studio-custom-form"
              onSubmit={(e) => {
                e.preventDefault();
                const label = field.trim();
                if (!label || locked) return;
                if (cols.some((c) => columnName(c).toLowerCase() === label.toLowerCase())) {
                  status(t("This column name already exists.", "اسم العمود مستخدم بالفعل."));
                  return;
                }
                change({
                  ...layout,
                  preset: "custom",
                  columns: [...layout.columns, customColumn(label, kind)],
                });
                setField("");
                status(t("Column added", "تمت إضافة العمود"));
              }}
            >
              <label>
                <span>{t("Column name", "اسم العمود")}</span>
                <input
                  type="text"
                  maxLength={32}
                  required
                  value={field}
                  disabled={locked}
                  placeholder={t("e.g. Serial number", "مثال: الرقم التسلسلي")}
                  onInput={(e) => setField(e.currentTarget.value)}
                />
              </label>
              <div class="studio-form-row">
                <label>
                  <span>{t("Value type", "نوع القيمة")}</span>
                  <select
                    value={kind}
                    disabled={locked}
                    onChange={(e) => setKind(e.currentTarget.value as CustomType)}
                  >
                    <option value="text">{t("Text", "نص")}</option>
                    <option value="number">{t("Number", "رقم")}</option>
                  </select>
                </label>
                <button class="studio-button studio-button-secondary" disabled={locked}>
                  <Icon name="plus" size={15} />
                  {t("Add column", "إضافة عمود")}
                </button>
              </div>
            </form>
            <p class="studio-hint">
              {t(
                "Custom values are saved in this browser tab.",
                "تُحفظ القيم المخصصة في تبويب المتصفح الحالي."
              )}
            </p>
          </section>
          <section class="studio-section studio-views-section">
            <div class="studio-section-heading">
              <h3>{t("Saved views", "التخطيطات المحفوظة")}</h3>
              <Icon name="bookmark" size={16} />
            </div>
            <form
              class="studio-save-form"
              onSubmit={(e) => {
                e.preventDefault();
                const title = name.trim();
                if (!title) return;
                const other = saved.filter((v) => v.name.toLowerCase() !== title.toLowerCase());
                p.onPreferences({
                  ...prefs,
                  savedViews: [{ name: title, layout, rowHeight: height }, ...other],
                });
                setName("");
                status(t("View saved", "تم حفظ التخطيط"));
              }}
            >
              <input
                type="text"
                maxLength={32}
                required
                value={name}
                onInput={(e) => setName(e.currentTarget.value)}
                aria-label={t("Saved view name", "اسم التخطيط المحفوظ")}
                placeholder={t("Name this view", "اسم هذا التخطيط")}
              />
              <button class="studio-button studio-button-secondary">{t("Save", "حفظ")}</button>
            </form>
            {saved.length ? (
              <div class="studio-saved-views">
                {saved.map((view) => (
                  <div class="studio-saved-view" key={view.name}>
                    <button
                      class="studio-load-view"
                      disabled={locked}
                      onClick={() =>
                        p.onPreferences({ ...withLayout(prefs, view.layout), rowHeight: view.rowHeight })
                      }
                      aria-label={t("Load view", "تحميل تخطيط") + " " + view.name}
                    >
                      <Icon name="bookmark" size={15} />
                      <span>{view.name}</span>
                      <small>
                        {view.layout.columns.filter((c) => c.visible).length} · {view.rowHeight}px
                      </small>
                    </button>
                    <button
                      class="studio-icon-button"
                      aria-label={t("Delete view", "حذف تخطيط") + " " + view.name}
                      onClick={() =>
                        p.onPreferences({
                          ...prefs,
                          savedViews: saved.filter((v) => v.name !== view.name),
                        })
                      }
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p class="studio-hint">
                {t("Save a layout to switch back to it anytime.", "احفظ التخطيط للعودة إليه في أي وقت.")}
              </p>
            )}
          </section>
          {feedback && (
            <div class="studio-feedback" role="status">
              <Icon name="check" size={15} />
              {feedback}
            </div>
          )}
        </div>
        <footer class="studio-footer">
          <button
            class="studio-reset"
            disabled={locked}
            onClick={() => {
              p.onPreferences({ ...withLayout(prefs, presetLayout("retail", layout)), rowHeight: 32 });
              status(t("Layout reset", "تمت إعادة ضبط التخطيط"));
            }}
          >
            <Icon name="refresh" size={15} />
            {t("Reset layout", "إعادة ضبط")}
          </button>
          <button class="studio-button studio-button-primary" onClick={onClose}>
            <Icon name="check" size={16} />
            {t("Done", "تم")}
          </button>
        </footer>
      </aside>
    </div>
  );
}
