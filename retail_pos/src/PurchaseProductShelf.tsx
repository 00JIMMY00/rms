import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "./Icon";
import { readJSON, writeJSON } from "./register";
import type { Translate } from "./SecondaryShared";
import "./purchase-product-shelf.css";

type ShelfView = "list" | "grid";

export function PurchaseProductShelf({
  t,
  open,
  close,
  count,
  children,
}: {
  t: Translate;
  open: boolean;
  close(): void;
  count: number;
  children: ComponentChildren;
}) {
  const user = document.getElementById("app")?.dataset.user || "";
  const key = "rms-retail:" + user + ":purchase-catalog-view";
  const [view, setView] = useState<ShelfView>(() =>
    readJSON<string>("localStorage", key) === "list" ? "list" : "grid",
  );
  const changeView = (choice: ShelfView) => {
    setView(choice);
    writeJSON("localStorage", key, choice);
  };
  return (
    <aside
      class={"pr-products pr-shelf " + (open ? "pr-open" : "")}
      data-view={view}
      aria-label={t("Purchase products", "أصناف الشراء")}
    >
      <header>
        <h2><Icon name="grid" size={17} />{t("Products", "الأصناف")}</h2>
        <div
          class="pr-view-options"
          role="group"
          aria-label={t("Product view", "عرض الأصناف")}
        >
          {(["grid", "list"] as const).map((choice) => {
            const label =
              choice === "grid"
                ? t("Grid view", "عرض شبكي")
                : t("List view", "عرض قائمة");
            return (
              <button
                key={choice}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={view === choice}
                onClick={() => changeView(choice)}
              >
                <Icon name={choice} size={16} />
              </button>
            );
          })}
        </div>
      </header>
      {children}
      <button class="pr-shelf-cart" type="button" onClick={close}>
        <Icon name="cart" size={17} />
        {t("View cart", "عرض السلة")} <span>({count})</span>
      </button>
    </aside>
  );
}
