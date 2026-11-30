import { useEffect, useState } from "preact/hooks";
import { OrderModal } from "./OrderDialogs";
import { Icon } from "./Icon";
import { rpc } from "./api";
import { defaults, translate, type Lang, type Workstation } from "./register";
import type { Preferences } from "./Shell";

export function Shortcuts({ lang }: { lang: Lang }) {
  const t = translate(lang);
  return (
    <div class="shortcuts-list">
      {[
        ["F2 /", t("Search / scan an item", "بحث / مسح صنف")],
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
  prefs,
  setPrefs,
  ws,
  context,
  session,
}: {
  lang: Lang;
  prefs: Preferences;
  setPrefs: (p: Preferences) => void;
  ws: Workstation;
  context: () => void;
  session: () => void;
}) {
  const t = translate(lang);
  const toggles = [
    {
      name: t("Show product catalog", "إظهار كاتالوج الأصناف"),
      value: prefs.showCatalog,
      set: () => setPrefs({ ...prefs, showCatalog: !prefs.showCatalog }),
    },
    ...(["barcode", "discount"] as const).map((key) => ({
      name:
        key === "barcode" ? t("Barcode column", "عمود الباركود") : t("Discount column", "عمود الخصم"),
      value: prefs.columns[key],
      set: () => setPrefs({ ...prefs, columns: { ...prefs.columns, [key]: !prefs.columns[key] } }),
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
              <h3>{t("Row density", "كثافة الصفوف")}</h3>
              <div class="settings-density-options">
                {(["compact", "comfortable"] as const).map((mode) => (
                  <button
                    class={"settings-density " + (mode === prefs.density ? "is-selected" : "")}
                    aria-pressed={mode === prefs.density}
                    onClick={() => setPrefs({ ...prefs, density: mode })}
                  >
                    <div class={"settings-density-preview " + mode}>
                      <i />
                      <i />
                      <i />
                    </div>
                    <div>
                      <b>{mode === "compact" ? t("Compact", "مضغوط") : t("Comfortable", "مريح")}</b>
                      <small>
                        {mode === "compact"
                          ? t("More items per screen", "أصناف أكثر لكل شاشة")
                          : t("Touch friendly", "مناسب للمس")}
                      </small>
                    </div>
                  </button>
                ))}
              </div>
            </div>
            <div class="settings-group">
              {toggles.map((item) => (
                <label class="settings-toggle-row">
                  <b>{item.name}</b>
                  <input type="checkbox" checked={item.value} onChange={item.set} />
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

type Customer = { name: string; customer_name: string; mobile_no?: string };
export function CustomerDialog({
  lang,
  store,
  onPick,
  onClose,
}: {
  lang: Lang;
  store: string;
  onPick: (c: Customer) => void;
  onClose: () => void;
}) {
  const t = translate(lang);
  const [query, search] = useState("");
  const [rows, setRows] = useState<Customer[]>([]);
  const [adding, add] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, showError] = useState("");
  const [busy, working] = useState(false);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      rpc<Customer[]>("get_customers", { search: query, limit: 50 })
        .then((result) => {
          if (current) {
            setRows(result);
            showError("");
          }
        })
        .catch((e) => {
          if (current) showError(e.message);
        });
    }, 140);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);
  return (
    <OrderModal
      title={adding ? t("New customer", "عميل جديد") : t("Choose customer", "اختيار العميل")}
      onClose={onClose}
      busy={busy}
    >
      <div class="modal-body order-fields">
        {adding ? (
          <form
            class="order-fields"
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              working(true);
              showError("");
              try {
                onPick(
                  await rpc<Customer>("create_customer", {
                    customer_name: name.trim(),
                    mobile_no: phone.trim(),
                    store,
                  })
                );
              } catch (e) {
                showError(String(e));
              } finally {
                working(false);
              }
            }}
          >
            <label>
              {t("Customer name", "اسم العميل")}
              <input
                class="input"
                required
                value={name}
                onInput={(e) => setName(e.currentTarget.value)}
              />
            </label>
            <label>
              {t("Mobile number", "رقم الهاتف")}
              <input
                class="input"
                type="tel"
                required
                value={phone}
                onInput={(e) => setPhone(e.currentTarget.value)}
              />
            </label>
            <button class="button primary" disabled={busy}>
              {t("Save customer", "حفظ العميل")}
            </button>
          </form>
        ) : (
          <>
            <input
              class="input"
              data-autofocus
              placeholder={t("Name or phone number", "الاسم أو رقم الهاتف")}
              aria-label={t("Search customers", "بحث العملاء")}
              value={query}
              onInput={(e) => search(e.currentTarget.value)}
            />
            <div class="retail-choices">
              {rows.map((c) => (
                <button onClick={() => onPick(c)}>
                  <strong>{c.customer_name}</strong>
                  <small>{c.mobile_no || c.name}</small>
                </button>
              ))}
            </div>
            <button class="button secondary" onClick={() => add(true)}>
              {t("New customer", "عميل جديد")}
            </button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </OrderModal>
  );
}

type Balance = { method: string; expected: number; actual?: number };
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
          const expected = rows.find((r) => r.method === method)?.expected;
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
              "Hold or clear the current cart before closing the shift.",
              "علّق السلة أو أفرغها قبل إغلاق الوردية."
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
