import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type IconName } from "./Icon";
import { OrderModal } from "./OrderDialogs";

export interface Command {
  label: string;
  description: string;
  icon: IconName;
  shortcut?: string;
  keywords?: string;
  run(): void;
}
export function Commands({
  commands,
  lang,
  close,
}: {
  commands: Command[];
  lang: string;
  close(): void;
}) {
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const [query, search] = useState("");
  const [index, select] = useState(0);
  const results = commands.filter((c) =>
    [c.label, c.description, c.keywords].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  );
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => list.current?.children[index]?.scrollIntoView({ block: "nearest" }), [index]);
  const execute = (c: Command) => {
    close();
    requestAnimationFrame(c.run);
  };
  return (
    <OrderModal
      title={t("Command center", "مركز الأوامر")}
      subtitle={t("Your register, one shortcut away.", "نقطة البيع على بُعد اختصار واحد.")}
      className="command-modal"
      onClose={close}
    >
      <div class="command-menu">
        <div class="command-search">
          <Icon name="search" />
          <input
            data-autofocus
            aria-label={t("Find a command", "ابحث عن أمر")}
            placeholder={t("What would you like to do?", "ماذا تريد أن تفعل؟")}
            value={query}
            onInput={(e) => {
              search(e.currentTarget.value);
              select(0);
            }}
            onKeyDown={(e) => {
              if (e.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                select(
                  Math.max(0, Math.min(results.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))
                );
              }
              if (e.key === "Enter" && results[index]) {
                e.preventDefault();
                execute(results[index]);
              }
            }}
          />
          <kbd>ESC</kbd>
        </div>
        <div class="command-results" ref={list}>
          {results.map((c, i) => (
            <button
              key={c.label}
              class={i === index ? "is-active" : ""}
              onMouseMove={() => select(i)}
              onClick={() => execute(c)}
            >
              <span class="command-icon">
                <Icon name={c.icon} />
              </span>
              <span>
                <b>{c.label}</b>
                <small>{c.description}</small>
              </span>
              {c.shortcut && <kbd>{c.shortcut}</kbd>}
            </button>
          ))}
          {!results.length && (
            <p class="command-empty">{t("No matching actions", "لا توجد إجراءات مطابقة")}</p>
          )}
        </div>
        <div class="command-hint">
          <span>{t("Quick actions", "إجراءات سريعة")}</span>
          <span>↑ ↓ · Enter</span>
        </div>
      </div>
    </OrderModal>
  );
}
