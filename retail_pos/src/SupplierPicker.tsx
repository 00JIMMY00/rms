import { useEffect, useRef, useState } from "preact/hooks";
import { rpc } from "./api";
import { Icon } from "./Icon";
import {
  ActivityDialog,
  Problem,
  errorText,
  useResource,
  type Translate,
} from "./SecondaryShared";

const api = "rms.api.retail_documents.";
export type Supplier = { name: string; title: string };

export function SupplierPicker({
  store,
  value,
  change,
  canCreate,
  disabled,
  t,
}: {
  store: string;
  value: Supplier | null;
  change(value: Supplier): void;
  canCreate: boolean;
  disabled: boolean;
  t: Translate;
}) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = t("Supplier", "المورد");

  function closeMenu() {
    setOpen(false);
    trigger.current?.focus();
  }
  function select(supplier: Supplier) {
    change(supplier);
    closeMenu();
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!picker.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  return (
    <div
      ref={picker}
      class="pr-supplier"
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
      }}
    >
      <span id="pr-supplier-label">{label}</span>
      <button
        ref={trigger}
        type="button"
        class="pr-supplier-trigger"
        disabled={disabled}
        aria-labelledby="pr-supplier-label pr-supplier-value"
        aria-expanded={open}
        aria-controls={open ? "pr-supplier-list" : undefined}
        onClick={() => setOpen(!open)}
      >
        <Icon name="user" size={15} />
        <span id="pr-supplier-value" dir="auto">
          {value?.title || t("Choose a supplier", "اختر موردًا")}
        </span>
        <Icon name="chevronDown" size={12} />
      </button>
      {open && (
        <SupplierList
          store={store}
          value={value?.name}
          t={t}
          select={select}
          create={
            canCreate
              ? () => {
                  closeMenu();
                  setCreating(true);
                }
              : undefined
          }
        />
      )}
      {creating && (
        <NewSupplier
          store={store}
          t={t}
          close={() => setCreating(false)}
          select={(supplier) => {
            setCreating(false);
            select(supplier);
          }}
        />
      )}
    </div>
  );
}

function SupplierList({
  store,
  value,
  t,
  select,
  create,
}: {
  store: string;
  value?: string;
  t: Translate;
  select(supplier: Supplier): void;
  create?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [{ term, start }, setPage] = useState({ term: "", start: 0 });
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    search.current?.focus();
  }, []);
  useEffect(() => {
    if (query.trim() === term) return;
    const timer = window.setTimeout(
      () => setPage({ term: query.trim(), start: 0 }),
      220,
    );
    return () => window.clearTimeout(timer);
  }, [query, term]);
  const result = useResource(
    () =>
      rpc<{ rows: Supplier[]; has_more: boolean }>(api + "suppliers", {
        store,
        term,
        start,
      }),
    [store, term, start],
  );

  return (
    <div class="pr-supplier-list" id="pr-supplier-list">
      <div class="pr-supplier-search">
        <input
          ref={search}
          type="search"
          value={query}
          aria-label={t("Search suppliers", "بحث الموردين")}
          placeholder={t("Supplier name or ID", "اسم المورد أو رمزه")}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
        />
        {create && (
          <button type="button" class="button secondary" onClick={create}>
            <Icon name="plus" size={15} />
            {t("New supplier", "مورد جديد")}
          </button>
        )}
      </div>
      {query.trim() !== term ? (
        <p role="status">{t("Searching…", "جارٍ البحث…")}</p>
      ) : result.error ? (
        <Problem t={t} message={result.error} retry={result.reload} />
      ) : !result.value ? (
        <p role="status">{t("Loading…", "جارٍ التحميل…")}</p>
      ) : (
        <>
          <div class="pr-supplier-results">
            {result.value.rows.map((supplier) => (
              <button
                type="button"
                key={supplier.name}
                aria-pressed={supplier.name === value}
                onClick={() => select(supplier)}
              >
                <strong dir="auto">{supplier.title}</strong>
                {supplier.name !== supplier.title && (
                  <small dir="auto">{supplier.name}</small>
                )}
              </button>
            ))}
            {!result.value.rows.length && (
              <p>{t("No matching suppliers", "لا يوجد موردون مطابقون")}</p>
            )}
          </div>
          {(start > 0 || result.value.has_more) && (
            <div class="pr-supplier-pages">
              <button
                type="button"
                class="button secondary"
                disabled={!start}
                onClick={() => {
                  search.current?.focus();
                  setPage({ term, start: 0 });
                }}
              >
                {t("First page", "الصفحة الأولى")}
              </button>
              <button
                type="button"
                class="button secondary"
                disabled={!result.value.has_more}
                onClick={() => {
                  search.current?.focus();
                  setPage({ term, start: start + result.value!.rows.length });
                }}
              >
                {t("Next", "التالي")}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function NewSupplier({
  store,
  t,
  close,
  select,
}: {
  store: string;
  t: Translate;
  close(): void;
  select(supplier: Supplier): void;
}) {
  const groups = useResource(
    () => rpc<string[]>(api + "supplier_groups", { store }),
    [store],
  );
  const [name, setName] = useState("");
  const [group, setGroup] = useState("");
  const [type, setType] = useState("Company");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const supplierGroup =
    group || (groups.value?.length === 1 ? groups.value[0] : "");
  async function save() {
    if (busy || !name.trim() || !supplierGroup) return;
    setBusy(true);
    setError("");
    try {
      select(
        await rpc<Supplier>(api + "create_supplier", {
          store,
          supplier_name: name.trim(),
          supplier_group: supplierGroup,
          supplier_type: type,
        }),
      );
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ActivityDialog
      title={t("New supplier", "مورد جديد")}
      close={close}
      busy={busy}
    >
      <div class="rd-form pr-supplier-editor">
        <label class="rd-field">
          {t("Supplier name", "اسم المورد")}
          <input
            class="input"
            maxLength={140}
            required
            autoFocus
            disabled={busy}
            value={name}
            onInput={(event) => setName(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void save();
              }
            }}
          />
        </label>
        <label class="rd-field">
          {t("Supplier group", "مجموعة الموردين")}
          <select
            class="input"
            required
            disabled={busy || !groups.value?.length}
            value={supplierGroup}
            onChange={(event) => setGroup(event.currentTarget.value)}
          >
            <option value="">{t("Choose a group", "اختر مجموعة")}</option>
            {groups.value?.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label class="rd-field">
          {t("Supplier type", "نوع المورد")}
          <select
            class="input"
            value={type}
            disabled={busy}
            onChange={(event) => setType(event.currentTarget.value)}
          >
            <option value="Company">{t("Company", "شركة")}</option>
            <option value="Individual">{t("Individual", "فرد")}</option>
            <option value="Partnership">{t("Partnership", "شراكة")}</option>
          </select>
        </label>
        {groups.error && (
          <Problem message={groups.error} retry={groups.reload} t={t} />
        )}
        {groups.value?.length === 0 && (
          <p>
            {t("No supplier groups available", "لا توجد مجموعات موردين متاحة")}
          </p>
        )}
        {error && <Problem message={error} t={t} />}
        <button
          class="button primary"
          type="button"
          disabled={busy || !name.trim() || !supplierGroup}
          onClick={() => void save()}
        >
          {busy
            ? t("Saving…", "جارٍ الحفظ…")
            : t("Save supplier", "حفظ المورد")}
        </button>
      </div>
    </ActivityDialog>
  );
}
