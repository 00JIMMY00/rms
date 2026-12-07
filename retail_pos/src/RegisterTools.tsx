import type { ComponentChildren } from "preact";
import { registerPath, type RegisterRoute } from "./routes";
import { useEffect, useRef, useState } from "preact/hooks";
import { OrderModal } from "./OrderDialogs";
import { Icon } from "./Icon";
import { printScope, rpc } from "./api";
import { defaults, translate, type Lang, type Profile, type ReceiptPrinter, type Workstation } from "./register";
import { RowHeight } from "./LayoutStudio";
import { heightFor, layoutFor, withLayout, patchColumn } from "./cartLayout";
import type { Preferences } from "./Shell";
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
  labels,display,
  prefs,
  setPrefs,
  ws,
  context,
  session,
  route, children, onProfile,
}: {
  lang: Lang;
  labels:()=>void;
  display:()=>void;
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
  const [savingPrinter, setSavingPrinter] = useState(false);
  const [printerError, setPrinterError] = useState("");
  const [testingPrinter, setTestingPrinter] = useState(false);
  const [testStatus, setTestStatus] = useState("");
  const profile = ws.profile;
  const device = profile?.default_printer || profile?.profile_printer;
  const [localEnabled, setLocalEnabled] = useState(() => !!window.rmsLocalPrint?.enabled());
  const localMode = !!profile?.workstation_usb || localEnabled;
  const storeName = ws.boot.store?.name;
  const localChoice = "workstation";
  const assignedChoice = profile?.default_printer ? "printer:" + profile.default_printer : "";
  const activeChoice = localEnabled ? localChoice : assignedChoice;
  const channelLabel = (channel?: string) => {
    if (channel === "Workstation USB") return t("Workstation USB", "USB على هذا الجهاز");
    if (channel === "Browser print dialog") return t("Browser print dialog", "نافذة طباعة المتصفح");
    return t("Network · CUPS", "الشبكة · CUPS");
  };
  const printerLabel = (printer: ReceiptPrinter) => printer.name + " · " + channelLabel(printer.channel);
  async function testPrinter() {
    if (!device || testingPrinter) return;
    type Job = {name: string; status: string; error?: string};
    setTestingPrinter(true);
    setPrinterError("");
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
      setPrinterError(error instanceof Error ? error.message : String(error));
    } finally {
      setTestingPrinter(false);
    }
  }
  const inherited = profile?.printer_choices?.find(printer => printer.name === profile.profile_printer);
  const inheritedLabel = inherited ? printerLabel(inherited)
    : profile?.profile_printer || channelLabel("Browser print dialog");
  async function changePrinter(choice: string) {
    setSavingPrinter(true);
    setTestStatus("");
    setPrinterError("");
    try {
      const useLocalQueue = choice === localChoice;
      const updateAssignment = !useLocalQueue && !!profile?.printer_choices && choice !== assignedChoice;
      const args = {store: storeName};
      const updated = updateAssignment
        ? await rpc<Profile>("set_default_printer", {...args, printer: choice.slice("printer:".length)}, false)
        : await rpc<Profile>("get_pos_context", args, useLocalQueue);
      if (useLocalQueue !== localEnabled) window.rmsLocalPrint.setEnabled(useLocalQueue);
      setLocalEnabled(useLocalQueue);
      onProfile(updated);
      setTestStatus(t("Printer selection saved.", "تم حفظ اختيار الطابعة."));
    } catch (error) {
      setPrinterError(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingPrinter(false);
    }
  }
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
  const groups = [
    { title: t("Preferences", "التفضيلات"), pages: [
      { id: "display", title: t("Display & layout", "الشاشة والتخطيط"), icon: "sliders" },
      { id: "shortcuts", title: t("Keyboard shortcuts", "اختصارات لوحة المفاتيح"), icon: "keyboard" },
    ] },
    { title: t("Workstation", "محطة العمل"), pages: [
      { id: "register", title: t("Register details", "تفاصيل نقطة البيع"), icon: "store" },
      { id: "devices", title: t("Devices & printing", "الأجهزة والطباعة"), icon: "printer" },
    ] },
  ] as const;
  const current = groups.flatMap(group => [...group.pages]).find(page => page.id === route.section) || groups[0].pages[0];
  const sectionUrl = (id: string) => registerPath("settings", id);
  return (
    <section class="secondary-view settings-view">
      <div class="settings-workspace">
        <nav class="settings-subnav" aria-label={t("Settings sections", "أقسام الإعدادات")}>
          {groups.map(group => <div class="settings-nav-group" key={group.title}>
            <h2>{group.title}</h2>
            {group.pages.map(page => <a key={page.id} href={sectionUrl(page.id)}
              aria-current={current.id === page.id ? "page" : undefined}
              onClick={event => {
                if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                route.go(sectionUrl(page.id));
              }}><Icon name={page.icon} size={17} />{page.title}</a>)}
          </div>)}
          <select class="settings-section-select" value={current.id} aria-label={t("Settings section", "قسم الإعدادات")}
            onChange={event => route.go(sectionUrl(event.currentTarget.value))}>
            {groups.map(group => <optgroup key={group.title} label={group.title}>
              {group.pages.map(page => <option key={page.id} value={page.id}>{page.title}</option>)}
            </optgroup>)}
          </select>
        </nav>
        <section class="secondary-panel settings-panel" aria-labelledby="settings-section-title">
          <header class="secondary-panel-heading"><div class="settings-section-title">
            <span class="settings-section-icon"><Icon name={current.icon} /></span>
            <h2 id="settings-section-title">{current.title}</h2>
          </div></header>
          {current.id === "display" && <>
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
            <div class="settings-restore"><button class="button secondary" onClick={() => setPrefs(defaults)}>
              <Icon name="refresh" size={15} />{t("Restore display defaults", "استعادة إعدادات العرض الافتراضية")}
            </button></div>
          </>}
          {current.id === "shortcuts" && children}
          {current.id === "register" &&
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
          }
          {current.id === "devices" &&
            <div class="modal-body order-fields">
              <div class="settings-print-card">
                <div class="settings-printer-row">
                  <label>{t("Receipt printer", "طابعة الإيصالات")}
                    <select class="input" value={activeChoice} disabled={!profile || savingPrinter || testingPrinter}
                      onChange={event => {
                        const choice = event.currentTarget.value;
                        event.currentTarget.value = activeChoice;
                        void changePrinter(choice);
                      }}>
                      {profile?.printer_choices ? <>
                        <option value="">{t("Use POS profile default", "استخدم الطابعة الافتراضية للملف")} · {inheritedLabel}</option>
                        {profile.default_printer && !profile.printer_choices.some(p => p.name === profile.default_printer) &&
                          <option disabled value={assignedChoice}>{profile.default_printer}</option>}
                        {profile.printer_choices.map(p => <option key={p.name} value={"printer:" + p.name}>{printerLabel(p)}</option>)}
                      </> : <option value={assignedChoice}>{profile?.receipt_printer ? printerLabel(profile.receipt_printer)
                        : device || channelLabel("Browser print dialog")}</option>}
                      <option value={localChoice}>{t("Local USB override · this browser", "استخدام USB محليًا · هذا المتصفح")}</option>
                    </select>
                  </label>
                  {!localMode && device && <button type="button" class="button secondary" disabled={savingPrinter || testingPrinter}
                    onClick={testPrinter}><Icon name="printer" size={16} />{t("Test print", "طباعة اختبار")}</button>}
                </div>
                <dl class="settings-print-destination">
                  <div><dt>{t("Connection", "طريقة الاتصال")}</dt><dd>{channelLabel(localMode ? "Workstation USB"
                    : device ? profile?.receipt_printer?.channel : "Browser print dialog")}</dd></div>
                  {!localMode && device && profile?.receipt_printer?.channel !== "Browser print dialog" &&
                    <div><dt>{t("CUPS queue", "قائمة CUPS")}</dt>
                      <dd>{profile?.receipt_printer?.queue_name || t("Queue unavailable", "قائمة الطباعة غير متاحة")}</dd></div>}
                </dl>
                {testStatus && <p role="status">{testStatus}</p>}
                {printerError && <p role="alert">{printerError}</p>}
              </div>
              {storeName && <LocalPrinterSettings key={storeName} store={storeName} active={localMode} t={t}/>}
              <button class="button secondary" onClick={labels}>{t("Print barcode labels","طباعة ملصقات الباركود")}</button>
              <button class="button secondary" onClick={display}>{t("Open customer display","فتح شاشة العميل")}</button>
              {ws.profile?.pos_profile && <a href={"/app/pos-profile/"+encodeURIComponent(ws.profile.pos_profile)} target="_blank" rel="noopener">{t("Receipt format and letterhead","تنسيق الإيصال والترويسة")}</a>}
            </div>
          }
        </section>
      </div>
    </section>
  );
}

function LocalPrinterSettings({store, active: useUSB, t}: {
  store: string; active: boolean; t: (en: string, ar: string) => string;
}) {
  const scope = printScope(store);
  const [certificate, setCertificate] = useState<File>();
  const [key, setKey] = useState<File>();
  const [pairVersion, setPairVersion] = useState(0);
  const [config, setConfig] = useState<{paired: boolean; queue?: string; width?: number}>();
  const [names, setNames] = useState<string[]>([]);
  const [history, setHistory] = useState<LocalPrintJob[]>([]);
  const [showHistory, setShowHistory] = useState(() => window.location.hash === "#usb-print-history");
  const [preview, setPreview] = useState<LocalPrintJob>();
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
    if (!useUSB && !showHistory) return;
    let active = true;
    const refresh = () => {
      const fail = (err: unknown) => { if (active) setError(String(err)); };
      if (useUSB) void window.rmsLocalPrint.settings().then(next => { if (active) setConfig(next); }).catch(fail);
      if (showHistory) void window.rmsLocalPrint.history(scope, 50).then(jobs => { if (active) setHistory(jobs); }).catch(fail);
    };
    refresh();
    window.addEventListener("rms-local-print", refresh);
    return () => { active = false; window.removeEventListener("rms-local-print", refresh); };
  }, [store, useUSB, showHistory]);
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
  return <div class="order-fields settings-print-card">
    {useUSB && <fieldset disabled={busy} class="order-fields settings-usb-fields">
      <legend>{t("USB queue on this computer", "قائمة طباعة USB على هذا الجهاز")}</legend>
      <div class="settings-printer-row">
        <label>{t("USB printer on this computer", "طابعة USB على هذا الجهاز")}
          <select class="input" value={config?.queue || ""} disabled={!config?.paired} onChange={event => {
            const queue = event.currentTarget.value;
            void run(() => window.rmsLocalPrint.binding(queue, config?.width || 512));
          }}>
            <option value="">{t("Select a local printer", "اختر طابعة محلية")}</option>
            {Array.from(new Set([config?.queue, ...names])).filter(Boolean).map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <button type="button" class="button secondary" disabled={!config?.paired} onClick={() => void run(async () => {
          const printers = await window.rmsLocalPrint.printers();
          setNames(printers);
          if (!printers.length) throw new Error(t("No local printers found.", "لم يتم العثور على طابعات محلية."));
          if (config?.queue && !printers.includes(config.queue)) {
            throw new Error(t("The saved USB queue is unavailable. Select a local printer.", "قائمة USB المحفوظة غير متاحة. اختر طابعة محلية."));
          }
          setMessage(t("Signed QZ connection verified.", "تم التحقق من اتصال QZ الموقّع."));
        })}>{t("Verify connection", "تحقق من الاتصال")}</button>
      </div>
      <div class="settings-printer-row">
        <label>{t("Printable width", "عرض الطباعة")}
          <select class="input" value={config?.width || 512} disabled={!config?.queue} onChange={event => {
            const width = Number(event.currentTarget.value);
            void run(() => window.rmsLocalPrint.binding(config!.queue!, width));
          }}><option value="512">512 dots</option><option value="576">576 dots</option></select>
        </label>
        <button type="button" class="button secondary" disabled={!config?.queue} onClick={() => void run(async () => showResult(await window.rmsLocalPrint.test(scope)))}>
          <Icon name="printer" size={16}/>{t("Test print", "طباعة اختبار")}
        </button>
      </div>
      <details open={!config?.paired}>
        <summary>{config?.paired ? t("QZ signing pair saved · manage", "زوج توقيع QZ محفوظ · إدارة") : t("Set up QZ Tray signing", "إعداد توقيع QZ Tray")}</summary>
        <div class="order-fields settings-usb-pair">
          {!config?.paired && <p>{t("In QZ Tray, open Advanced → Site Manager → Create New. Select both files generated on this computer.",
            "في QZ Tray افتح Advanced ثم Site Manager ثم Create New واختر الملفين الناتجين على هذا الجهاز.")}</p>}
          <label>{t("QZ certificate", "شهادة QZ")}<input key={"certificate-" + pairVersion} type="file" accept=".txt,.crt,.pem" onChange={event => setCertificate(event.currentTarget.files?.[0])}/></label>
          <label>{t("QZ private key", "مفتاح QZ الخاص")}<input key={"key-" + pairVersion} type="file" accept=".pem" onChange={event => setKey(event.currentTarget.files?.[0])}/></label>
          <div class="settings-printer-row">
            <button type="button" class="button secondary" disabled={!certificate || !key} onClick={() => void run(async () => {
              await window.rmsLocalPrint.importPair(certificate!, key!);
              setCertificate(undefined); setKey(undefined); setPairVersion(value => value + 1);
              setMessage(t("Matching pair saved. Verify the QZ connection.", "تم حفظ الزوج المطابق. تحقق من اتصال QZ."));
            })}>{t("Save signing pair", "حفظ زوج التوقيع")}</button>
          </div>
        </div>
      </details>
    </fieldset>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    <details id="usb-print-history" open={showHistory} onToggle={event => setShowHistory(event.currentTarget.open)}>
      <summary>{t("USB print history on this device", "سجل طباعة USB على هذا الجهاز")}</summary>
      {!history.length && <p>{t("No local print jobs for this store.", "لا توجد مهام طباعة محلية لهذا المتجر.")}</p>}
      {history.map(job => <div key={job.name} class="order-fields">
        <strong>{job.reference} · {statusLabel(job.status)}{job.copyOf ? " · COPY" : ""}</strong>
        <small>{new Date(job.created).toLocaleString()} · {job.printer} · {t("Attempts", "المحاولات")} {job.attempts}</small>
        {job.error && <span>{job.error}</span>}
        <div class="settings-printer-row">
          <button type="button" class="button secondary" onClick={() => setPreview(preview?.name === job.name ? undefined : job)}>{t("View slip", "عرض الإيصال")}</button>
          {["Failed", "Check printer", "Sent to printer"].includes(job.status) &&
            <button type="button" class="button secondary" disabled={busy || !useUSB} onClick={() => void run(async () => showResult(
              await window.rmsLocalPrint.print(scope, undefined, job.status === "Failed" ? "retry" : "copy", job.name)
            ))}>{job.status === "Failed" ? t("Retry", "إعادة المحاولة") : t("Print copy", "طباعة نسخة")}</button>}
        </div>
        {preview?.name === job.name && <>
          <img src={preview.preview} alt={job.reference} style={{maxWidth:"100%", alignSelf:"start"}}/>
          <ol>{job.history.map((attempt, index) => <li key={index}>
            {new Date(attempt.at).toLocaleString()} · {statusLabel(attempt.status)}{attempt.error && " · " + attempt.error}
          </li>)}</ol>
        </>}
      </div>)}
    </details>
  </div>;
}

type Balance = { method: string; opening?: number; expected: number; actual?: number };
type ShiftCheckout = {name: string; status: "Queued" | "Failed"; reference_docname: string; modified: string;
  error?: string; customer?: string; total?: number; currency?: string};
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
  const [checkouts, setCheckouts] = useState<ShiftCheckout[]>([]);
  const [reviewed, setReviewed] = useState<Record<string, string>>({});
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [busy, working] = useState(false);
  const [error, showError] = useState("");
  const [retry, again] = useState(0);
  useEffect(() => {
    setRows([]);
    setCounts({});
    setCheckouts([]);
    setReviewed({});
    showError("");
  }, [session?.name, boot.store?.name]);
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    if (session && boot.store) {
      rpc<{balances: Balance[]; checkouts: ShiftCheckout[]}>("rms.api.retail_register.balances", {
        store: boot.store.name, include_checkouts: 1,
      })
        .then((result) => {
          if (!current) return;
          setRows(result.balances);
          setCheckouts(result.checkouts);
          if (session.status === "Closing")
            setCounts(Object.fromEntries(result.balances.map((r) => [r.method, String(r.actual ?? "")])));
          if (result.checkouts.some(row => row.status === "Queued"))
            timer = setTimeout(() => again(n => n + 1), 3000);
        })
        .catch((e) => {
          if (current) showError(e.message);
        });
    } else setCounts(Object.fromEntries((profile?.payments || []).map((r) => [r.mode_of_payment, "0"])));
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [session?.name, boot.store?.name, retry]);
  const methods = session
    ? rows.map((r) => r.method)
    : (profile?.payments || []).map((r) => r.mode_of_payment);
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
          reviewed_checkouts: Object.fromEntries(checkouts
            .filter(row => row.status === "Failed" && reviewed[row.name] === row.modified)
            .map(row => [row.name, row.modified])),
        });
        message =
          result.status === "Closing"
            ? result.message || t("Consolidation in progress", "جارٍ تجميع الفواتير")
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
      </form>
    </OrderModal>
  );
}
