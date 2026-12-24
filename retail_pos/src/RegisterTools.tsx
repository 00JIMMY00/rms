import type { ComponentChildren } from "preact";
import { registerPath, registerPrinter, type RegisterRoute } from "./routes";
import { useContext, useEffect, useRef, useState } from "preact/hooks";
import { OrderModal } from "./OrderDialogs";
import { Icon, type IconName } from "./Icon";
import { printScope, rpc } from "./api";
import { defaults, translate, type Lang, type Profile, type Workstation } from "./register";
import { RowHeight } from "./LayoutStudio";
import { heightFor, layoutFor, withLayout, patchColumn } from "./cartLayout";
import { LayoutStudioContext, type Preferences } from "./Shell";
import { checkoutShortcuts, keyChoices, type ShortcutId, type CheckoutShortcuts } from "./shortcuts";

export function Shortcuts({ lang, shortcuts, setShortcuts, saved, tender }: {
  lang: Lang;
  shortcuts: CheckoutShortcuts;
  setShortcuts: (keys: CheckoutShortcuts) => void;
  saved: boolean;
  tender?: string;
}) {
  const t = translate(lang);
  const labels: Record<ShortcutId, string> = {
    save: t("Save invoice", "حفظ الفاتورة"), saveAndPrint: t("Save and print", "حفظ وطباعة"),
    search: t("Search / scan", "بحث / مسح صنف"), searchAlt: t("Search / scan · alternate", "بحث / مسح · بديل"),
    customer: t("Choose customer", "اختيار العميل"), hold: t("Hold order", "تعليق الطلب"),
    pay: t("Open payment", "فتح الدفع"), payAlt: t("Open payment · alternate", "فتح الدفع · بديل"),
    commands: t("Quick actions", "إجراءات سريعة"), layout: t("Customize layout", "تخصيص التخطيط"),
    close: t("Close dialog", "إغلاق النافذة"), help: t("Keyboard shortcuts", "اختصارات لوحة المفاتيح"),
  };
  const ids = Object.keys(labels) as ShortcutId[];
  function picker(id: ShortcutId) {
    return <label class="shortcut-action" key={id}>
      <span class="shortcut-action-copy">{labels[id]}</span>
      <span class="shortcut-key-picker">
        <select dir="ltr" aria-label={labels[id]} value={shortcuts[id]}
          onChange={event => setShortcuts({ ...shortcuts, [id]: event.currentTarget.value })}>
          {keyChoices(id).map(key => {
            const owner = ids.find(other => other !== id && shortcuts[other] === key);
            return <option key={key} value={key} disabled={!!owner}>{owner ? key + " · " + labels[owner] : key}</option>;
          })}
        </select>
        <Icon name="chevronDown" size={14} />
      </span>
    </label>;
  }
  return (
    <div class="shortcut-editor">
      <section><h3>{t("Fast checkout", "البيع السريع")}</h3>
        <p>{tender ? <>{t("Records the full amount as", "يسجّل المبلغ بالكامل بطريقة الدفع")} <strong>{tender}</strong>.</>
          : t("An open shift with a payment method is required.", "يلزم فتح وردية تتضمن طريقة دفع.")}</p>
        <div class="shortcut-grid">{picker("save")}{picker("saveAndPrint")}</div>
      </section>
      <section><h3>{t("Register shortcuts", "اختصارات نقطة البيع")}</h3>
        <div class="shortcut-grid">{ids.slice(2).map(picker)}</div>
      </section>
        <div class="shortcut-preferences">
          <span role="status" class={saved ? "" : "shortcut-storage-error"}>{saved
            ? t("Saved for this cashier on this browser", "محفوظة لهذا الكاشير على هذا المتصفح")
            : t("Changes will reset when you reload.", "ستُعاد الاختصارات عند تحديث الصفحة.")}</span>
          <button type="button" onClick={() => setShortcuts(checkoutShortcuts)}>
            <Icon name="refresh" size={15} />{t("Restore defaults", "استعادة الاختصارات الافتراضية")}
          </button>
        </div>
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
  route, children, onProfile, onLanguage,
}: {
  onLanguage: () => void;
  lang: Lang;
  prefs: Preferences;
  setPrefs: (p: Preferences) => void;
  ws: Workstation;
  context: () => void;
  session: () => void;
  route: RegisterRoute;
  onProfile: (profile: Profile) => void;
  children: ComponentChildren;
}) {
  const t = translate(lang);
  const layout = layoutFor(prefs);
  const openStudio = useContext(LayoutStudioContext);
  const [query, setQuery] = useState("");
  const column = (key: "barcode" | "discount") => ({
    value: !!layout.columns.find(c => c.id === key)?.visible,
    disabled: layout.locked || (layout.columns.filter(c => c.visible).length === 1 && prefs.columns[key]),
    set: (visible: boolean) => setPrefs(withLayout(prefs, patchColumn(layout, key, { visible }))),
  });
  const unlock = layout.locked ? t("Unlock the cart layout to change this.", "افتح قفل تخطيط السلة لتغيير هذا الخيار.") : "";
  // To add an option, add one entry to a section's items. The page and the search both read this list.
  const sections: SettingSection[] = [
    { id: "appearance", icon: "sun", title: t("Appearance", "المظهر"), help: t("Saved for this cashier on this browser.", "تُحفظ لهذا الكاشير على هذا المتصفح."), items: [
      { id: "theme", title: t("Theme", "المظهر"), help: t("Dark is easier on the eyes in low light.", "الداكن أريح للعين في الإضاءة الخافتة."), keywords: "dark light night day داكن فاتح",
        control: name => <Segments name={name} value={prefs.theme === "night" ? "night" : "day"} onChange={theme => setPrefs({ ...prefs, theme })}
          options={[["day", t("Light", "فاتح")], ["night", t("Dark", "داكن")]]} /> },
      { id: "language", title: t("Language", "اللغة"), help: t("Changes the register and its direction.", "تغيّر لغة نقطة البيع واتجاهها."), keywords: "arabic english عربي إنجليزي",
        control: name => <Segments name={name} value={lang} onChange={next => { if (next !== lang) onLanguage(); }}
          options={[["en", "English"], ["ar", "العربية"]]} /> },
      { id: "sidebar", title: t("Sidebar", "القائمة الجانبية"), help: t("Icons leave more room for products. Small screens always use icons.", "الأيقونات تترك مساحة أكبر للأصناف. الشاشات الصغيرة تعرض الأيقونات دائمًا."), keywords: "navigation menu تنقل قائمة",
        control: name => <Segments name={name} value={prefs.sidebar || "open"} onChange={sidebar => setPrefs({ ...prefs, sidebar })}
          options={[["open", t("Full", "كاملة")], ["closed", t("Icons", "أيقونات")]]} /> },
      { id: "restore", title: t("Restore display defaults", "استعادة إعدادات العرض الافتراضية"), help: t("Resets appearance, selling mode and cart table. Keeps your language and shortcuts.", "يعيد ضبط المظهر ووضع البيع وجدول السلة، مع الاحتفاظ باللغة والاختصارات."), keywords: "reset إعادة",
        control: () => <button type="button" class="button secondary" onClick={() => setPrefs(defaults)}><Icon name="refresh" size={16} />{t("Restore", "استعادة")}</button> },
    ] },
    { id: "selling", icon: "store", title: t("Selling", "البيع"), help: t("How the Sell screen works. Phones always use Browse.", "طريقة عمل شاشة البيع. تستخدم الهواتف وضع التصفح دائمًا."), items: [
      { id: "mode", title: t("Selling mode", "وضع البيع"), help: t("Browse shows product tiles. Scan shows a wide cart table for barcodes.", "التصفح يعرض بطاقات الأصناف. المسح يعرض جدول سلة واسعًا للباركود."), keywords: "catalog tiles كتالوج",
        control: name => <Segments name={name} value={prefs.showCatalog ? "browse" : "scan"} onChange={mode => setPrefs({ ...prefs, showCatalog: mode === "browse" })}
          options={[["browse", t("Browse", "تصفح")], ["scan", t("Scan", "مسح")]]} /> },
    ] },
    { id: "cart", icon: "columns", title: t("Cart table", "جدول السلة"), help: t("The table used in Scan mode.", "الجدول المستخدم في وضع المسح."), items: [
      ...([["barcode", t("Barcode column", "عمود الباركود")], ["discount", t("Discount column", "عمود الخصم")]] as const).map(([key, title]) => ({
        id: key, title, help: unlock || t("Show this column in the cart.", "إظهار هذا العمود في السلة."),
        control: (name: string) => <Switch name={name} {...column(key)} /> })),
      { id: "columns", title: t("All columns", "كل الأعمدة"), help: t("Choose, reorder, resize and save column layouts.", "اختر الأعمدة ورتبها وغيّر عرضها واحفظ التخطيط."), keywords: "layout studio تخطيط",
        control: () => <button type="button" class="button secondary" onClick={openStudio}>{t("Customize", "تخصيص")}</button> },
      { id: "rows", title: t("Row height", "ارتفاع الصف"), help: unlock, keywords: "touch dense size لمس حجم", block: true,
        control: () => <RowHeight lang={lang} value={heightFor(prefs)} disabled={layout.locked}
          onChange={rowHeight => setPrefs({ ...prefs, rowHeight })} preview /> },
    ] },
    { id: "devices", icon: "printer", title: t("Devices & printing", "الأجهزة والطباعة"), help: t("Receipt printer for this register.", "طابعة الإيصالات لنقطة البيع هذه."),
      keywords: "printer usb qz cups receipt test طابعة إيصال",
      panel: <ReceiptPrinterSettings key={ws.boot.store?.name} ws={ws} onProfile={onProfile} t={t}/> },
    { id: "shortcuts", icon: "keyboard", title: t("Keyboard shortcuts", "اختصارات لوحة المفاتيح"), help: t("Choose the key for each action.", "اختر المفتاح لكل إجراء."),
      keywords: "keys f1 f2 f3 f4 f8 f9 hotkeys مفاتيح", panel: children },
    { id: "register", icon: "terminal", title: t("Register details", "تفاصيل نقطة البيع"), help: t("Set by your manager in the POS Profile.", "يحددها المدير في ملف نقطة البيع."), items: [
      ...[
        ["store", t("Store", "الفرع"), ws.boot.store?.title],
        ["profile", t("POS profile", "ملف نقطة البيع"), ws.profile?.pos_profile],
        ["prices", t("Price list", "قائمة الأسعار"), ws.profile?.selling_price_list],
        ["currency", t("Currency", "العملة"), ws.profile?.currency],
      ].map(([id, title, value]) => ({ id: id!, title: title!, control: () => <bdi class="set-value">{value || "—"}</bdi> })),
      { id: "order", title: t("Order details", "بيانات الطلب"), help: t("Order type and price list for the current sale.", "نوع الطلب وقائمة أسعار البيع الحالي."),
        control: () => <button type="button" class="button secondary" onClick={context}>{t("Change", "تغيير")}</button> },
      { id: "session", title: t("Cashier session", "وردية الكاشير"), help: t("Open, count or close your shift.", "افتح ورديتك أو اجردها أو أغلقها."), keywords: "shift till وردية",
        control: () => <button type="button" class="button secondary" onClick={session}>{t("Manage", "إدارة")}</button> },
    ] },
  ];
  const current = sections.find(section => section.id === route.section) || sections[0];
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...text: (string | undefined)[]) => {
    const value = text.join(" ").toLocaleLowerCase();
    return words.every(word => value.includes(word));
  };
  const shown = !words.length ? [current] : sections.flatMap(section => {
    if (hit(section.title, section.keywords)) return [section];
    const items = section.items?.filter(item => hit(section.title, item.title, item.help, item.keywords));
    return items?.length ? [{ ...section, items }] : [];
  });
  function open(event: MouseEvent, id: string) {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setQuery("");
    route.go(registerPath("settings", id));
  }
  return (
    <section class="secondary-view settings-view set-page">
      <header class="set-head">
        <h1>{t("Settings", "الإعدادات")}</h1>
        <label class="set-search"><Icon name="search" size={18} />
          <input type="search" value={query} aria-label={t("Search settings", "بحث في الإعدادات")}
            placeholder={t("Search settings", "ابحث في الإعدادات")} onInput={event => setQuery(event.currentTarget.value)} />
        </label>
      </header>
      <div class="set-body">
        <nav class="set-nav" aria-label={t("Settings sections", "أقسام الإعدادات")}>
          {sections.map(section => <a key={section.id} href={registerPath("settings", section.id)}
            aria-current={!words.length && current === section ? "page" : undefined} onClick={event => open(event, section.id)}>
            <Icon name={section.icon} size={19} /><span>{section.title}</span></a>)}
        </nav>
        <div class="set-content">
          {shown.map(section => <section key={section.id} aria-labelledby={"set-" + section.id}>
            <h2 id={"set-" + section.id}>{section.title}</h2>
            <p class="set-help">{section.help}</p>
            {!section.items ? (words.length
              ? <div class="set-card"><div class="set-row"><div><b>{section.title}</b><small>{section.help}</small></div>
                <a class="button secondary" href={registerPath("settings", section.id)} onClick={event => open(event, section.id)}>{t("Open", "فتح")}</a></div></div>
              : <div class="set-panel">{section.panel}</div>)
            : <div class="set-card">{section.items.map(item => <div key={item.id} class={"set-row" + (item.block ? " is-block" : "")}>
              {!item.block && <div><b>{item.title}</b>{item.help && <small>{item.help}</small>}</div>}
              {item.control(item.title)}
              {item.block && item.help && <small>{item.help}</small>}
            </div>)}</div>}
          </section>)}
          {!shown.length && <div class="set-empty" role="status"><Icon name="search" size={28} />
            <b>{t("No matching settings", "لا توجد إعدادات مطابقة")}</b>
            <button type="button" class="button secondary" onClick={() => setQuery("")}>{t("Clear search", "مسح البحث")}</button></div>}
        </div>
      </div>
    </section>
  );
}

type SettingItem = {
  id: string;
  title: string;
  help?: string;
  /** Extra search words, in both languages. */
  keywords?: string;
  /** The control brings its own label and takes the full width. */
  block?: boolean;
  control(name: string): ComponentChildren;
};
type SettingSection = {
  id: string; icon: IconName; title: string; help: string; keywords?: string;
  items?: SettingItem[];
  /** For a section with its own editor instead of rows. */
  panel?: ComponentChildren;
};
function Segments<Value extends string>({ name, value, options, onChange }: {
  name: string; value: Value; options: [Value, string][]; onChange(value: Value): void;
}) {
  return <div class="rx-segments" role="group" aria-label={name}>
    {options.map(([id, label]) => <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>{label}</button>)}
  </div>;
}
function Switch({ name, value, disabled, set }: { name: string; value: boolean; disabled?: boolean; set(value: boolean): void }) {
  return <input class="set-switch" type="checkbox" role="switch" aria-label={name} checked={value} disabled={disabled}
    onChange={event => set(event.currentTarget.checked)} />;
}

function ReceiptPrinterSettings({ws, onProfile, t}: {
  ws: Workstation; onProfile: (profile: Profile) => void; t: (en: string, ar: string) => string;
}) {
  const [draftChoice, setDraftChoice] = useState<string>();
  const [savingPrinter, setSavingPrinter] = useState(false);
  const [printerError, setPrinterError] = useState("");
  const [saveStatus, setSaveStatus] = useState("");
  const [testingPrinter, setTestingPrinter] = useState(false);
  const [testStatus, setTestStatus] = useState("");
  const [testError, setTestError] = useState("");
  const profile = ws.profile;
  const device = profile?.default_printer || profile?.profile_printer;
  const [localEnabled, setLocalEnabled] = useState(() => !!window.rmsLocalPrint?.enabled());
  const usbChannel = "Workstation USB";
  const assignedUSB = !!profile?.workstation_usb;
  const localMode = assignedUSB || localEnabled;
  const storeName = ws.boot.store?.name;
  const localChoice = "workstation";
  const assignedChoice = profile?.default_printer ? "printer:" + profile.default_printer : "";
  const activeChoice = localMode ? localChoice : assignedChoice;
  const choice = draftChoice ?? activeChoice;
  const hasChange = choice !== activeChoice;
  const busy = savingPrinter || testingPrinter;
  const channel = profile?.receipt_printer?.channel;
  const channelLabel = (channel?: string) => {
    if (channel === usbChannel) return t("USB printer (QZ Tray)", "طابعة USB (QZ Tray)");
    if (channel === "Browser print dialog") return t("Browser print dialog", "نافذة طباعة المتصفح");
    return t("Network · CUPS", "الشبكة · CUPS");
  };
  async function testPrinter() {
    if (!device || busy || hasChange) return;
    type Job = {name: string; status: string; error?: string};
    setTestingPrinter(true);
    setTestError("");
    setTestStatus(t("Sending test slip…", "جارٍ إرسال ورقة الاختبار…"));
    try {
      let job = await rpc<Job>("rms.api.thermal_print.test_printer", {
        store: ws.boot.store?.name, expected_printer: device,
      });
      const deadline = Date.now() + 15000;
      while (["Queued", "Printing"].includes(job.status) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 750));
        job = await rpc<Job>("rms.api.thermal_print.status", {name: job.name});
      }
      if (job.status === "Print dialog requested")
        setTestStatus(t("Test slip opened for printing", "تم فتح ورقة الاختبار للطباعة"))
      else if (job.status === "Printed")
        setTestStatus(t("Test slip printed", "تمت طباعة ورقة الاختبار"));
      else if (["Submitted", "Sent to printer"].includes(job.status))
        setTestStatus(t("Test slip submitted. Check the printer for paper output.", "أُرسلت ورقة الاختبار للطباعة. تحقق من خروجها من الطابعة."));
      else if (["Queued", "Printing"].includes(job.status))
        setTestStatus(t("Test slip is still in the print queue", "ورقة الاختبار ما زالت في قائمة الطباعة") + " · " + job.name);
      else throw new Error(job.error || job.status);
    } catch (error) {
      setTestStatus("");
      setTestError(error instanceof Error ? error.message : String(error));
    } finally {
      setTestingPrinter(false);
    }
  }
  const fallback = channelLabel("Browser print dialog");
  const usbLabel = channelLabel(usbChannel);
  const activeLabel = localMode ? usbLabel : device || fallback;
  const activeSource = localMode
    ? t("Prints to the local printer selected below", "تطبع على الطابعة المحلية المحددة أدناه")
    : profile?.default_printer
      ? t("Cashier printer", "طابعة الكاشير")
      : t("POS profile default", "الطابعة الافتراضية لملف نقطة البيع");

  async function changePrinter(destination: string) {
    if (!profile || !storeName || busy) return;
    setSavingPrinter(true);
    setSaveStatus("");
    setPrinterError("");
    try {
      const useLocalQueue = destination === localChoice;
      const updateAssignment = !useLocalQueue && !!profile.printer_choices && destination !== assignedChoice;
      const args = {store: storeName};
      const updated = updateAssignment
        ? await rpc<Profile>("set_default_printer", {...args, printer: destination.slice("printer:".length)}, false)
        : await rpc<Profile>("get_pos_context", args, useLocalQueue);
      if (useLocalQueue !== localEnabled) window.rmsLocalPrint.setEnabled(useLocalQueue);
      setLocalEnabled(useLocalQueue);
      onProfile(updated);
      setDraftChoice(undefined);
      setSaveStatus(t("Printer selection saved.", "تم حفظ اختيار الطابعة."));
    } catch (error) {
      setPrinterError(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingPrinter(false);
    }
  }

  if (!profile || !storeName) {
    return <p class="settings-print-loading" role={ws.profileError ? "alert" : "status"}>
      {ws.profileError || (storeName ? t("Loading printer settings…", "جارٍ تحميل إعدادات الطابعة…")
        : t("Choose a store to manage receipt printing.", "اختر فرعًا لإدارة طباعة الإيصالات."))}
    </p>;
  }

  const assignedPrinterMissing = !!profile.default_printer &&
    !profile.printer_choices?.some(printer => printer.name === profile.default_printer);
  const profileUsesUSB = profile.printer_choices?.some(printer =>
    printer.name === profile.profile_printer && printer.channel === usbChannel);
  const otherPrinters = profile.printer_choices?.filter(printer => printer.channel !== usbChannel);
  const restoreSavedUSB = localEnabled && assignedUSB;
  const restoreUSBProfile = profileUsesUSB && !!profile.default_printer;
  const queue = !localMode && !!device && channel !== "Browser print dialog";
  const connection = localMode ? usbLabel : device ? channelLabel(channel) : fallback;
  const canTest = !localMode && !!device;

  return <div class="settings-print">
    <section class="settings-print-card settings-printer-card" aria-labelledby="receipt-printer-title">
      <header class="settings-print-current">
        <span class="settings-print-icon"><Icon name="printer" size={22}/></span>
        <div class="settings-print-current-copy">
          <h3 id="receipt-printer-title">{t("Active receipt printer", "طابعة الإيصالات الحالية")}</h3>
          <strong><bdi>{activeLabel}</bdi></strong>
          <p>{registerPrinter ? registerPath("pos") : activeSource}</p>
        </div>
        {canTest && <>
          <button type="button" class="button primary" disabled={busy || hasChange} onClick={testPrinter}>
            <Icon name="printer" size={17}/>{t("Test print", "طباعة اختبار")}
          </button>
          <p class="settings-print-feedback" role="status">{testStatus}</p>
          {testError && <p class="settings-print-error" role="alert">{testError}</p>}
        </>}
      </header>
      {!registerPrinter && <form class="settings-print-form" onSubmit={event => {
        event.preventDefault();
        if (hasChange) void changePrinter(choice);
      }}>
        <div class="settings-printer-row">
          <label class="settings-print-field">{t("Choose a printer", "اختر طابعة")}
            <select class="input" value={choice} disabled={busy}
              aria-describedby={printerError ? "settings-printer-error" : hasChange ? "settings-printer-change" : undefined}
              onChange={event => {
                setDraftChoice(event.currentTarget.value);
                setPrinterError("");
                setSaveStatus("");
                setTestStatus("");
                setTestError("");
              }}>
              {otherPrinters ? <>
                {!profileUsesUSB &&
                  <option value="">{t("POS profile default", "الطابعة الافتراضية لملف نقطة البيع")} · {profile.profile_printer || fallback}</option>}
                {!assignedUSB && assignedPrinterMissing &&
                  <option disabled value={assignedChoice}>{profile.default_printer}</option>}
                {otherPrinters.map(printer => <option key={printer.name} value={"printer:" + printer.name}>
                  {printer.name} · {channelLabel(printer.channel)}
                </option>)}
              </> : !assignedUSB && <option value={assignedChoice}>{device || fallback}</option>}
              <option value={localChoice}>{usbLabel}</option>
            </select>
          </label>
          <button type="submit" class={hasChange ? "button primary" : "button secondary"} disabled={busy || !hasChange}>
            {savingPrinter ? t("Saving…", "جارٍ الحفظ…") : t("Save printer", "حفظ الطابعة")}
          </button>
        </div>
        {(restoreSavedUSB || restoreUSBProfile) && <details class="settings-print-advanced">
          <summary>{t("Printer defaults", "إعدادات الطابعة الافتراضية")}</summary>
          <div class="settings-print-details">
            {restoreSavedUSB && <button type="button" class="button secondary" disabled={busy}
              onClick={() => void changePrinter(assignedChoice)}>
              {t("Turn off this browser’s USB override", "أوقف تجاوز إعداد الطابعة عبر USB في هذا المتصفح")}
            </button>}
            {restoreUSBProfile && <button type="button" class="button secondary" disabled={busy}
              onClick={() => void changePrinter("")}>
              {t("Restore POS profile default", "استعد الطابعة الافتراضية لملف نقطة البيع")}
            </button>}
          </div>
        </details>}
        <p class="settings-print-feedback" role="status">{saveStatus}</p>
        {printerError
          ? <p id="settings-printer-error" class="settings-print-error" role="alert">{printerError}</p>
          : hasChange && <p id="settings-printer-change" class="settings-print-hint">
            {t("Save your selection to switch printers.", "احفظ اختيارك لتبديل الطابعة.")}
          </p>}
      </form>}
    </section>
    {localMode && <LocalPrinterSettings store={storeName} t={t}/>}
    <div class="settings-print-options">
      {profile.pos_profile && <a class="settings-print-card settings-receipt-link"
        href={"/app/pos-profile/" + encodeURIComponent(profile.pos_profile)} target="_blank" rel="noopener">
        <span class="settings-print-icon"><Icon name="receipt" size={21}/></span>
        <span class="settings-receipt-link-copy">
          <strong>{t("Receipt format and letterhead", "تنسيق الإيصال والترويسة")}</strong>
          <small>{t("Opens the POS profile in a new tab", "يفتح ملف نقطة البيع في علامة تبويب جديدة")}</small>
        </span>
        <Icon name="externalLink" size={17}/>
      </a>}
      <section class="settings-print-card settings-print-connection" aria-labelledby="printer-connection-title">
        <h3 id="printer-connection-title">{t("Connection details", "تفاصيل الاتصال")}</h3>
        <dl>
          <div><dt>{t("Method", "طريقة الاتصال")}</dt><dd>{connection}</dd></div>
          {queue && <div><dt>{t("CUPS queue", "قائمة CUPS")}</dt>
            <dd><bdi>{profile.receipt_printer?.queue_name || t("Queue unavailable", "قائمة الطباعة غير متاحة")}</bdi></dd>
          </div>}
        </dl>
      </section>
    </div>
  </div>;
}

function LocalPrinterSettings({store, t}: {
  store: string; t: (en: string, ar: string) => string;
}) {
  const scope = printScope(store);
  const [certificate, setCertificate] = useState<File>();
  const [key, setKey] = useState<File>();
  const [pairVersion, setPairVersion] = useState(0);
  const [config, setConfig] = useState<{paired: boolean; queue?: string; width?: number}>();
  const [names, setNames] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const running = useRef(false);
  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true); setMessage(""); setError("");
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { running.current = false; setBusy(false); }
  }
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void window.rmsLocalPrint.settings()
        .then(next => { if (active) setConfig(next); })
        .catch(err => { if (active) setError(String(err)); });
    };
    refresh();
    window.addEventListener("rms-local-print", refresh);
    return () => { active = false; window.removeEventListener("rms-local-print", refresh); };
  }, [store]);
  const statusLabel = (status: LocalPrintJob["status"]) => ({
    Queued: t("Queued", "في الانتظار"),
    Printing: t("In progress", "قيد الطباعة"),
    "Sent to printer": t("Submitted · output unverified", "أُرسل للطباعة · لم يُتحقق من خروجه"),
    Failed: t("Failed", "فشلت الطباعة"),
    "Check printer": t("Check printer", "تحقق من الطابعة"),
  })[status];
  function showResult(job: LocalPrintJob) {
    if (job.error) setError(job.error);
    else setMessage(statusLabel(job.status) + " · " + job.printer);
  }
  const queue = config?.queue || "";
  const unavailable = !!(queue && names && !names.includes(queue));
  const availablePrinters = Array.from(new Set([queue, ...names ?? []])).filter(Boolean);
  return <section class="settings-print-card" aria-labelledby="usb-printer-title">
    <h3 id="usb-printer-title">{t("USB printer on this computer", "طابعة USB على هذا الجهاز")}</h3>
    <fieldset disabled={busy} class="settings-usb-fields" aria-labelledby="usb-printer-title">
      <p class="settings-print-hint">{config?.paired
        ? t("Find printers connected to this computer, then choose one for receipts.", "ابحث عن الطابعات المتصلة بهذا الجهاز، ثم اختر طابعة للإيصالات.")
        : t("Set up QZ Tray signing to find your USB printer.", "أعدّ توقيع QZ Tray للعثور على طابعة USB.")}</p>
      <div class="settings-printer-row">
        <label class="settings-print-field">{t("Local printer", "الطابعة المحلية")}
          <select class="input" value={queue} disabled={!config?.paired || availablePrinters.length === 0} onChange={event => {
            const selectedQueue = event.currentTarget.value;
            event.currentTarget.value = queue;
            void run(async () => {
              await window.rmsLocalPrint.binding(selectedQueue, config?.width || 512);
              setConfig(await window.rmsLocalPrint.settings());
              setMessage(t("USB printer saved.", "تم حفظ طابعة USB."));
            });
          }}>
            <option value="">{t("Select a local printer", "اختر طابعة محلية")}</option>
            {availablePrinters.map(name => <option key={name} value={name} disabled={name === queue && unavailable}>{name}</option>)}
          </select>
        </label>
        <button type="button" class="button secondary" disabled={!config?.paired} onClick={() => void run(async () => {
          const printers = await window.rmsLocalPrint.printers();
          setNames(printers);
          if (!printers.length) throw new Error(t("No local printers found.", "لم يتم العثور على طابعات محلية."));
          if (config?.queue && !printers.includes(config.queue)) {
            throw new Error(t("The saved USB queue is unavailable. Select a local printer.", "قائمة USB المحفوظة غير متاحة. اختر طابعة محلية."));
          }
          setMessage(t("Printers found. Choose a local printer above.", "تم العثور على طابعات. اختر طابعة محلية أعلاه."));
        })}>{t("Find printers", "البحث عن الطابعات")}</button>
      </div>
      <div class="settings-print-actions">
        <button type="button" class="button secondary" disabled={!queue || unavailable} onClick={() => void run(async () => showResult(await window.rmsLocalPrint.test(scope)))}>
          <Icon name="printer" size={16}/>{t("Test print", "طباعة اختبار")}
        </button>
      </div>
      {config && <details class="settings-print-advanced" open={!config.paired}>
        <summary>{config.paired ? t("USB setup and paper width", "إعداد USB وعرض الورق") : t("Set up QZ Tray signing", "إعداد توقيع QZ Tray")}</summary>
        <div class="settings-print-details settings-usb-pair">
          {config.paired && <label class="settings-print-field">{t("Printable width", "عرض الطباعة")}
            <select class="input" value={config.width || 512} disabled={!queue || unavailable} onChange={event => {
              const width = Number(event.currentTarget.value);
              event.currentTarget.value = String(config.width || 512);
              void run(async () => {
                await window.rmsLocalPrint.binding(queue, width);
                setConfig(await window.rmsLocalPrint.settings());
                setMessage(t("Printable width saved.", "تم حفظ عرض الطباعة."));
              });
            }}><option value="512">{t("512 dots", "512 نقطة")}</option><option value="576">{t("576 dots", "576 نقطة")}</option></select>
          </label>}
          {!config?.paired && <p>{t("In QZ Tray, open Advanced → Site Manager → Create New. Select both files generated on this computer.",
            "في QZ Tray افتح Advanced ثم Site Manager ثم Create New واختر الملفين الناتجين على هذا الجهاز.")}</p>}
          <label class="settings-print-field">{t("QZ certificate", "شهادة QZ")}<input key={"certificate-" + pairVersion} type="file" accept=".txt,.crt,.pem" onChange={event => setCertificate(event.currentTarget.files?.[0])}/></label>
          <label class="settings-print-field">{t("QZ private key", "مفتاح QZ الخاص")}<input key={"key-" + pairVersion} type="file" accept=".pem" onChange={event => setKey(event.currentTarget.files?.[0])}/></label>
          <div class="settings-printer-row">
            <button type="button" class="button secondary" disabled={!certificate || !key} onClick={() => void run(async () => {
              await window.rmsLocalPrint.importPair(certificate!, key!);
              setCertificate(undefined); setKey(undefined); setPairVersion(value => value + 1);
              setMessage(t("Signing pair saved. Select Find printers to continue.", "تم حفظ زوج التوقيع. اختر البحث عن الطابعات للمتابعة."));
            })}>{t("Save signing pair", "حفظ زوج التوقيع")}</button>
          </div>
        </div>
      </details>}
    </fieldset>
    <p class="settings-print-feedback" role="status">{busy ? t("Working…", "جارٍ التنفيذ…") : message}</p>
    {error && <p class="settings-print-error" role="alert">{error}</p>}
  </section>;
}

type Balance = { method: string; expected?: number; actual?: number };
type ShiftCheckout = {name: string; status: "Queued" | "Failed"; reference_docname: string; modified: string;
  error?: string; customer?: string; total?: number; currency?: string};
export function SessionDialog({
  ws,
  lang,
  dirty,
  onStore,
  onClose,
  onChanged,
  locked,
  onSwitchCashier,
}: {
  locked?: boolean;
  onSwitchCashier: () => void;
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
  const [checkouts, setCheckouts] = useState<ShiftCheckout[]>([]);
  const [reviewed, setReviewed] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [deposit, setDeposit] = useState("");
  const [busy, working] = useState(false);
  const [error, showError] = useState("");
  const [retry, again] = useState(0);
  const drawer = session ? session.drawer : boot.drawer;
  const cashMethods = (profile?.payments || []).filter(r => r.type === "Cash").map(r => r.mode_of_payment);
  useEffect(() => {
    setRows([]);
    setCounts({});
    setCheckouts([]);
    setReviewed({});
    setDeposit("");
    showError("");
  }, [session?.name, boot.store?.name]);
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    if (session && boot.store) {
      rpc<{balances: Balance[]; checkouts: ShiftCheckout[]; deposit?: number}>("rms.api.retail_register.balances", {
        store: boot.store.name, include_checkouts: 1,
      })
        .then((result) => {
          if (!current) return;
          setRows(result.balances);
          setCheckouts(result.checkouts);
          if (session.status === "Closing") setDeposit(String(result.deposit ?? 0));
          if (session.status === "Closing")
            setCounts(Object.fromEntries(result.balances.map((r) => [r.method, String(r.actual ?? "")])));
          if (result.checkouts.some(row => row.status === "Queued"))
            timer = setTimeout(() => again(n => n + 1), 3000);
        })
        .catch((e) => {
          if (current) showError(e.message);
        });
    } else setCounts(Object.fromEntries((profile?.payments || []).map((r) =>
      // A blind count starts empty: a prefilled 0 could be submitted as the drawer's cash.
      [r.mode_of_payment, r.mode_of_payment !== cashMethods[0] ? "0"
        : drawer && drawer.carried === undefined ? "" : String(drawer?.carried ?? 0)])));
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [session?.name, boot.store?.name, retry]);
  const methods = session
    ? rows.map((r) => r.method)
    : (profile?.payments || []).map((r) => r.mode_of_payment);
  const countedCash = methods.filter(m => cashMethods.includes(m)).reduce((sum, m) => sum + (Number(counts[m]) || 0), 0);
  const unresolved = checkouts.some(row => row.status === "Queued" || reviewed[row.name] !== row.modified);
  const retryCheckout = async (row: ShiftCheckout) => {
    if (!boot.store || busy) return;
    working(true);
    showError("");
    try {
      await rpc("rms.api.retail_register.retry_failed_checkout", {store: boot.store.name, name: row.name, modified: row.modified});
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    } finally {
      again(n => n + 1);
      working(false);
    }
  };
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
          background: 1,
          ...(drawer ? {deposit_amount: Number(deposit)} : {}),
          reviewed_checkouts: Object.fromEntries(checkouts
            .filter(row => row.status === "Failed" && reviewed[row.name] === row.modified)
            .map(row => [row.name, row.modified])),
        });
        message =
          result.status === "Closing"
            ? t("Shift closed. Invoices are saving in the background.", "تم إقفال الوردية. جارٍ حفظ الفواتير في الخلفية.")
            : t("Session closed", "تم إغلاق الوردية");
      } else await rpc("open_session", { store: boot.store.name, opening_amounts: amounts });
      await onChanged(message);
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
      if (session) again(n => n + 1);
    } finally {
      working(false);
    }
  };
  const retryClosing = async (name: string) => {
    working(true);
    showError("");
    try {
      await rpc("rms.api.pos.retry_closing", {session_name: name});
      await onChanged(t("Retrying the previous shift.", "جارٍ إعادة محاولة الوردية السابقة."));
    } catch (e) {
      showError(e instanceof Error ? e.message : String(e));
    } finally {
      working(false);
    }
  };
  let step = 0;
  const card = (tone: string, title: string, help: string, field: ComponentChildren, note?: ComponentChildren) => (
    <label class={"shift-card is-" + tone}>
      <span class="shift-card-head"><b>{++step}</b><strong>{title}</strong></span>
      <span class="shift-card-help">{help}</span>
      {field}
      {note}
    </label>
  );
  return (
    <OrderModal
      title={
        session
          ? t("Close your shift", "إقفال الوردية")
          : t("Open your shift", "فتح الوردية")
      }
      onClose={onClose}
      busy={busy}
      locked={locked}
    >
      <form
        class="modal-body order-fields"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {session ? <p class="shift-place"><bdi>{boot.store?.title}</bdi>{drawer && <> · <bdi>{drawer.title}</bdi></>}</p> : <>
          <label>
            {t("Store", "الفرع")}
            <select
              class="input"
              disabled={busy}
              value={boot.store?.name}
              onChange={(e) => void onStore(e.currentTarget.value)}
            >
              {boot.stores.map((s) => (
                <option value={s.name}>{s.title}</option>
              ))}
            </select>
          </label>
          {drawer && <p class="shift-place"><bdi>{drawer.title}</bdi>
            {drawer.carried === null && <> · {t("First shift on this drawer. The opening cash comes from the main safe.",
              "أول وردية على هذا الدرج. نقدية الافتتاح من الخزنة الرئيسية.")}</>}
            {drawer.carried != null && <> · {t("Left by the last shift", "المتبقي من الوردية السابقة")} {drawer.carried.toFixed(2)} {profile?.currency}</>}
          </p>}
          {boot.pending_closings?.map(row => <div class={"shift-pending" + (row.failed ? " is-failed" : "")} role="status" key={row.name}>
            <span>{row.failed
              ? t("The previous shift's invoices were not saved. Retry, or tell your manager.", "لم يتم حفظ فواتير الوردية السابقة. أعد المحاولة أو أبلغ المدير.")
              : t("The previous shift's invoices are still saving. You can open the new shift now.", "جارٍ حفظ فواتير الوردية السابقة. يمكنك فتح وردية جديدة الآن.")}
              {row.error && <small>{row.error}</small>}</span>
            {row.failed && <button type="button" class="button secondary" disabled={busy}
              onClick={() => void retryClosing(row.name)}>{t("Retry", "إعادة المحاولة")}</button>}
          </div>)}
        </>}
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
          const cash = cashMethods.includes(method);
          const difference = expected != null && counts[method] ? Number(counts[method]) - expected : null;
          return card(
            cash ? "cash" : "other",
            method,
            session
              ? cash
                ? t("Count the notes and coins in your drawer. Type the total.", "عُدّ النقود الورقية والمعدنية في الدرج واكتب الإجمالي.")
                : t("Add up this shift's receipts for this payment method. Type the total.", "اجمع إيصالات هذه الطريقة خلال الوردية واكتب الإجمالي.")
              : cash
                ? t("Count the cash in the drawer before your first sale.", "عُدّ النقدية في الدرج قبل أول عملية بيع.")
                : t("Amount already recorded on this method. Usually 0.", "الرصيد المسجل مسبقاً على هذه الطريقة. غالباً 0."),
            <input
              class="input"
              type="number"
              step="any"
              min="0"
              required
              placeholder={t("Counted amount", "المبلغ الفعلي")}
              value={counts[method] ?? ""}
              onInput={(e) => setCounts({ ...counts, [method]: e.currentTarget.value })}
            />,
            <>
              {expected != null && <span class="shift-card-note">
                {t("Expected", "المتوقع")} <b>{expected.toFixed(2)} {profile?.currency}</b>
                {difference != null && <span class={difference < -0.005 ? "is-short" : difference > 0.005 ? "is-over" : "is-even"}>
                  {t("Difference", "الفرق")} {difference.toFixed(2)}
                </span>}
              </span>}
              {!session && drawer?.carried != null && method === cashMethods[0] &&
                Number(counts[method]) !== drawer.carried && <span class="shift-card-note" role="status">
                  {t("Difference from the last shift", "الفرق عن الوردية السابقة")} {(Number(counts[method]) - drawer.carried).toFixed(2)}
                </span>}
            </>
          );
        })}
        {session && drawer && card(
          "safe",
          t("Hand over to the main safe", "توريد إلى الخزنة الرئيسية"),
          t("The cash you take out of the drawer and give to the safe. Type 0 to leave it all.",
            "النقدية التي تخرجها من الدرج وتسلمها للخزنة. اكتب 0 لتركها كلها."),
          <input class="input" type="number" step="any" min="0" max={countedCash} required
            disabled={session.status === "Closing"}
            placeholder={drawer.main_safe}
            value={deposit} onInput={(e) => setDeposit(e.currentTarget.value)} />,
          <span class="shift-card-note">
            {t("Stays in the drawer for the next shift", "يتبقى في الدرج للوردية التالية")}{" "}
            <b>{(countedCash - Number(deposit)).toFixed(2)} {profile?.currency}</b>
          </span>
        )}
        {checkouts.length > 0 && <section aria-live="polite">
          <strong>{t("Retail checkouts to resolve", "عمليات بيع تحتاج إلى مراجعة")} ({checkouts.length})</strong>
          {checkouts.map(row => <div key={row.name}>
            <p><strong>{row.reference_docname}</strong> {row.customer && <>· {row.customer} </>}
              {row.total != null && <>· {Number(row.total).toFixed(2)} {row.currency} </>}
              · {row.status === "Queued" ? t("Saving invoice…", "جارٍ حفظ الفاتورة…") :
              row.error || t("Invoice save failed", "تعذّر حفظ الفاتورة")}</p>
            {row.status === "Failed" && <>
              <button type="button" class="button secondary" disabled={busy}
                onClick={() => void retryCheckout(row)}>{t("Retry invoice save", "إعادة محاولة حفظ الفاتورة")}</button>
              <label><input type="checkbox" disabled={busy} checked={reviewed[row.name] === row.modified}
                onChange={e => setReviewed({...reviewed, [row.name]: e.currentTarget.checked ? row.modified : ""})} />
                {t("I collected no payment for this sale. Cancel this checkout when I close the shift.",
                   "لم أستلم أي دفعة لهذه العملية. ألغِ عملية البيع عند إغلاق الوردية.")}
              </label>
            </>}
          </div>)}
        </section>}
        {dirty && session && (
          <p role="alert">
            {t(
              "Finish or clear the current cart before closing the shift.",
              "أكمل السلة أو أفرغها قبل إغلاق الوردية."
            )}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        {session && (!rows.length || checkouts.length > 0 || error) && (
          <button type="button" class="button secondary" onClick={() => again(retry + 1)}>
            {t("Refresh balances", "تحديث الأرصدة")}
          </button>
        )}
        <button
          class="button primary"
          disabled={
            !methods.length ||
            busy ||
            unresolved ||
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
        {locked && <div class="shift-exits">
          <button type="button" disabled={busy} onClick={onSwitchCashier}>{t("Switch cashier", "تبديل الكاشير")}</button>
          <a href="/app">{t("Open Desk", "فتح المكتب")}</a>
        </div>}
      </form>
    </OrderModal>
  );
}
