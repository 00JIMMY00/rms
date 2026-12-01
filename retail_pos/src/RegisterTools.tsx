import { useEffect, useState } from "preact/hooks";
import { OrderModal } from "./OrderDialogs";
import { Icon } from "./Icon";
import { rpc } from "./api";
import { defaults, translate, type Lang, type Workstation } from "./register";
import { RowHeight } from "./LayoutStudio";
import { heightFor, layoutFor, withLayout, patchColumn } from "./cartLayout";
import type { Preferences } from "./Shell";

export function Shortcuts({ lang }: { lang: Lang }) {
  const t = translate(lang);
  return (
    <div class="shortcuts-list">
      {[
        ["F2 /", t("Search / scan an item", "بحث / مسح صنف")],
        ["Ctrl + K", t("Quick actions", "إجراءات سريعة")],
        ["Ctrl + Shift + L", t("Customize layout", "تخصيص التخطيط")],
        ["F4", t("Choose customer", "اختيار العميل")],
        ["F8", t("Hold the current order", "تعليق الطلب الحالي")],
        ["F9", t("Open payment", "فتح الدفع")],
        ["Ctrl + Enter", t("Open payment", "فتح الدفع")],
        ["Esc", t("Close dialog", "إغلاق النافذة")],
        ["?", t("Keyboard shortcuts", "اختصارات لوحة المفاتيح")],
      ].map(([key, label]) => (
        <div key={key}>
          <span>{label}</span>
          <kbd>{key}</kbd>
        </div>
      ))}
    </div>
  );
}

export function Settings({
  lang,
  labels,display,
  prefs,
  setPrefs,
  ws,
  context,
  session,
}: {
  lang: Lang;
  labels:()=>void;
  display:()=>void;
  prefs: Preferences;
  setPrefs: (p: Preferences) => void;
  ws: Workstation;
  context: () => void;
  session: () => void;
}) {
  const t = translate(lang);
  const layout = layoutFor(prefs);
  const toggles = [
    {
      name: t("Night appearance", "المظهر الليلي"),
      value: prefs.theme !== "day",
      set: () => setPrefs({ ...prefs, theme: prefs.theme === "day" ? "night" : "day" }),
    },
    {
      name: t("Show product catalog", "إظهار كاتالوج الأصناف"),
      value: prefs.showCatalog,
      set: () => setPrefs({ ...prefs, showCatalog: !prefs.showCatalog }),
    },
    ...(["barcode", "discount"] as const).map((key) => ({
      name:
        key === "barcode" ? t("Barcode column", "عمود الباركود") : t("Discount column", "عمود الخصم"),
      value: !!layout.columns.find((c) => c.id === key)?.visible,
      disabled:
        layout.locked || (layout.columns.filter((c) => c.visible).length === 1 && prefs.columns[key]),
      set: () => setPrefs(withLayout(prefs, patchColumn(layout, key, { visible: !prefs.columns[key] }))),
    })),
  ];
  return (
    <section class="secondary-view settings-view">
      <header class="secondary-page-heading">
        <div>
          <h1>{t("Settings", "الإعدادات")}</h1>
          <p>
            {t("Row density, catalog, and invoice columns.", "كثافة الصفوف والكاتالوج وأعمدة الفاتورة.")}
          </p>
        </div>
      </header>
      <div class="settings-layout">
        <div class="settings-main">
          <section class="secondary-panel settings-panel">
            <div class="secondary-panel-heading">
              <div class="settings-section-title">
                <span class="settings-section-icon">
                  <Icon name="sliders" />
                </span>
                <h2>{t("Display & layout", "الشاشة والتخطيط")}</h2>
              </div>
            </div>
            <div class="settings-group">
              <RowHeight
                lang={lang}
                value={heightFor(prefs)}
                disabled={layout.locked}
                onChange={(rowHeight) => setPrefs({ ...prefs, rowHeight })}
                preview
              />
            </div>
            <div class="settings-group">
              {toggles.map((item) => (
                <label class="settings-toggle-row">
                  <b>{item.name}</b>
                  <input
                    type="checkbox"
                    checked={item.value}
                    disabled={"disabled" in item && !!item.disabled}
                    onChange={item.set}
                  />
                </label>
              ))}
            </div>
          </section>
          <section class="secondary-panel settings-panel">
            <div class="secondary-panel-heading">
              <h2>{t("Register", "إعدادات نقطة البيع")}</h2>
            </div>
            <div class="settings-group">
              {[
                [t("Store", "الفرع"), ws.boot.store?.title],
                [t("POS profile", "ملف نقطة البيع"), ws.profile?.pos_profile],
                [t("Price list", "قائمة الأسعار"), ws.profile?.selling_price_list],
                [t("Currency", "العملة"), ws.profile?.currency],
              ].map(([label, value]) => (
                <div class="settings-toggle-row">
                  <b>{label}</b>
                  <span>{value || "—"}</span>
                </div>
              ))}
              <div class="modal-actions">
                <button class="button secondary" onClick={context}>
                  {t("Order details", "بيانات الطلب")}
                </button>
                <button class="button primary" onClick={session}>
                  {t("Cashier session", "وردية الكاشير")}
                </button>
              </div>
            </div>
          </section>
        </div>
        <aside class="settings-aside">
          <section class="secondary-panel settings-panel"><div class="secondary-panel-heading"><h2>{t("Register devices","أجهزة نقطة البيع")}</h2></div>
            <div class="modal-body order-fields">
              <button class="button secondary" onClick={labels}>{t("Print barcode labels","طباعة ملصقات الباركود")}</button>
              <button class="button secondary" onClick={display}>{t("Open customer display","فتح شاشة العميل")}</button>
              {ws.profile?.pos_profile && <a href={"/app/pos-profile/"+encodeURIComponent(ws.profile.pos_profile)} target="_blank" rel="noopener">{t("Receipt format and letterhead","تنسيق الإيصال والترويسة")}</a>}
            </div>
          </section>
          <section class="settings-shortcuts">
            <Icon name="keyboard" size={35} />
            <h2>{t("Keyboard shortcuts", "اختصارات لوحة المفاتيح")}</h2>
            <Shortcuts lang={lang} />
          </section>
          <section class="secondary-panel settings-reset">
            <Icon name="refresh" />
            <h3>{t("Display preferences", "تفضيلات العرض")}</h3>
            <button class="button secondary" onClick={() => setPrefs(defaults)}>
              {t("Restore defaults", "استعادة الإعدادات الافتراضية")}
            </button>
          </section>
        </aside>
      </div>
    </section>
  );
}

type Balance = { method: string; opening?: number; expected: number; actual?: number };
export function SessionDialog({
  ws,
  lang,
  dirty,
  onStore,
  onClose,
  onChanged,
}: {
  ws: Workstation;
  lang: Lang;
  dirty: boolean;
  onStore: (store: string) => Promise<void>;
  onClose: () => void;
  onChanged: (message: string) => Promise<void>;
}) {
  const { boot, profile } = ws;
  const session = boot.session;
  const t = translate(lang);
  const [rows, setRows] = useState<Balance[]>([]);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [busy, working] = useState(false);
  const [error, showError] = useState("");
  const [retry, again] = useState(0);
  useEffect(() => {
    let current = true;
    setRows([]);
    setCounts({});
    showError("");
    if (session && boot.store) {
      rpc<Balance[]>("rms.api.retail_register.balances", { store: boot.store.name })
        .then((result) => {
          if (!current) return;
          setRows(result);
          if (session.status === "Closing")
            setCounts(Object.fromEntries(result.map((r) => [r.method, String(r.actual ?? "")])));
        })
        .catch((e) => {
          if (current) showError(e.message);
        });
    } else setCounts(Object.fromEntries((profile?.payments || []).map((r) => [r.mode_of_payment, "0"])));
    return () => {
      current = false;
    };
  }, [session?.name, boot.store?.name, retry]);
  const methods = session
    ? rows.map((r) => r.method)
    : (profile?.payments || []).map((r) => r.mode_of_payment);
  const submit = async () => {
    if (busy || !boot.store || !methods.length) return;
    working(true);
    showError("");
    try {
      const amounts = Object.fromEntries(methods.map((key) => [key, Number(counts[key])]));
      let message = t("Session opened", "تم فتح الوردية");
      if (session) {
        const result = await rpc<{ status: string; message?: string }>("close_session", {
          session_name: session.name,
          actual_amounts: amounts,
        });
        message =
          result.status === "Closing"
            ? result.message || t("Consolidation in progress", "جارٍ تجميع الفواتير")
            : t("Session closed", "تم إغلاق الوردية");
      } else await rpc("open_session", { store: boot.store.name, opening_amounts: amounts });
      await onChanged(message);
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    } finally {
      working(false);
    }
  };
  return (
    <OrderModal
      title={
        session
          ? t("Reconcile cashier session", "مطابقة وردية الكاشير")
          : t("Open cashier session", "فتح وردية الكاشير")
      }
      subtitle={session?.name}
      onClose={onClose}
      busy={busy}
    >
      <form
        class="modal-body order-fields"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label>
          {t("Store", "الفرع")}
          <select
            class="input"
            disabled={!!session || busy}
            value={boot.store?.name}
            onChange={(e) => void onStore(e.currentTarget.value)}
          >
            {boot.stores.map((s) => (
              <option value={s.name}>{s.title}</option>
            ))}
          </select>
        </label>
        {ws.profileError && <p role="alert">{ws.profileError}</p>}
        {!boot.store && (
          <p>
            {t(
              "No enabled store is assigned to this cashier on this site.",
              "لا يوجد فرع متاح لهذا الكاشير على هذا الموقع."
            )}
          </p>
        )}
        {methods.map((method) => {
          const balance = rows.find((r) => r.method === method);
          const expected = balance?.expected;
          return (
            <label>
              {method}
              <input
                class="input"
                type="number"
                step="any"
                min="0"
                required
                placeholder={t("Counted amount", "المبلغ الفعلي")}
                value={counts[method] ?? ""}
                onInput={(e) => setCounts({ ...counts, [method]: e.currentTarget.value })}
              />
              {expected != null && (
                <small>
                  {balance?.opening != null && <>
                    {t("Opening", "رصيد الافتتاح")} {balance.opening.toFixed(2)} · {t("Net movement", "صافي الحركة")} {(expected - balance.opening).toFixed(2)} ·{" "}
                  </>}
                  {t("Expected", "المتوقع")} {expected} {profile?.currency}
                  {counts[method] &&
                    " · " +
                      t("Difference", "الفرق") +
                      " " +
                      (Number(counts[method]) - expected).toFixed(2)}
                </small>
              )}
            </label>
          );
        })}
        {dirty && session && (
          <p role="alert">
            {t(
              "Finish or clear the current cart before closing the shift.",
              "أكمل السلة أو أفرغها قبل إغلاق الوردية."
            )}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {session && !rows.length && (
          <button type="button" class="button secondary" onClick={() => again(retry + 1)}>
            {t("Refresh balances", "تحديث الأرصدة")}
          </button>
        )}
        <button
          class="button primary"
          disabled={
            !methods.length ||
            busy ||
            !!(session && dirty) ||
            (!session && !boot.permissions.can_checkout)
          }
        >
          {session?.status === "Closing"
            ? t("Check consolidation", "تحقق من التجميع")
            : session
            ? t("Close and reconcile", "مطابقة وإقفال")
            : t("Open session", "فتح الوردية")}
        </button>
      </form>
    </OrderModal>
  );
}
