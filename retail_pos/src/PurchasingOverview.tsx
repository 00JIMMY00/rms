import { Icon } from "./Icon";
import { rpc } from "./api";
import { registerPath, type RegisterRoute } from "./routes";
import { Problem, useResource, type Translate } from "./SecondaryShared";
import "./purchasing-overview.css";

type Metrics = {
  invoices?: { total: number; drafts: number; outstanding: number };
  requests?: { total: number; drafts: number; awaiting_receipt: number };
};

export default function PurchasingOverview({ store, t, route, revision }: {
  store: string;
  t: Translate;
  route: RegisterRoute;
  revision: number;
}) {
  const summary = useResource(
    () => rpc<Metrics>("rms.api.retail_documents.purchasing_metrics", { store }),
    [store, revision],
  );
  const data = summary.value;
  const cards = [
    {
      list: "invoices",
      icon: "receipt",
      label: t("Purchase invoices", "فواتير الشراء"),
      linkLabel: t("View purchase invoices", "عرض فواتير الشراء"),
      description: t("Supplier invoices recorded for this store.", "فواتير الموردين المسجلة لهذا الفرع."),
      total: data?.invoices?.total,
      drafts: data?.invoices?.drafts,
      metric: {
        label: t("Awaiting payment", "بانتظار السداد"),
        description: t("Submitted invoices with a positive outstanding balance.", "الفواتير المعتمدة التي لها رصيد مستحق."),
        value: data?.invoices?.outstanding,
      },
    },
    {
      list: "material-requests",
      icon: "list",
      label: t("Material requests", "طلبات المواد"),
      linkLabel: t("View material requests", "عرض طلبات المواد"),
      description: t("Material requests recorded for this store.", "طلبات المواد المسجلة لهذا الفرع."),
      total: data?.requests?.total,
      drafts: data?.requests?.drafts,
      metric: {
        label: t("Awaiting receipt", "بانتظار الاستلام"),
        description: t("Active submitted requests with items still to receive.", "الطلبات المعتمدة النشطة التي لم تُستلم أصنافها بالكامل."),
        value: data?.requests?.awaiting_receipt,
      },
    },
  ] as const;
  return (
    <section class="pi-screen purchasing-overview" aria-labelledby="purchasing-overview-title">
      <div class="pi-inner">
        <header class="pi-heading">
          <div class="pi-title">
            <div class="pi-heading-icon"><Icon name="package" size={24} /></div>
            <div>
              <h1 id="purchasing-overview-title">{t("Purchasing overview", "نظرة عامة على المشتريات")}</h1>
              <small dir="auto">{store}</small>
            </div>
          </div>
          {data && <small class="purchasing-scope">{t("All records", "كل السجلات")}</small>}
        </header>
        {summary.error ? <Problem message={summary.error} retry={summary.reload} t={t} />
          : !data ? <p role="status">{t("Loading purchasing metrics…", "جارٍ تحميل مؤشرات المشتريات…")}</p>
          : !data.invoices && !data.requests
            ? <p role="status">{t("You don’t have access to purchasing records for this store.", "ليس لديك صلاحية عرض سجلات المشتريات لهذا الفرع.")}</p>
            : <div class="purchasing-metric-grid">
              {cards.filter(card => card.total !== undefined).map(card => {
                const path = registerPath("documents", card.list);
                return (
                  <article class="purchasing-metric-card" key={card.list}>
                    <header>
                      <span class="purchasing-metric-icon"><Icon name={card.icon} size={21} /></span>
                      <h2>{card.label}</h2>
                    </header>
                    <p class="purchasing-metric-total" title={card.description}>
                      <strong>{card.total?.toLocaleString()}</strong>
                      <span>{t("Total records", "إجمالي السجلات")}</span>
                    </p>
                    <dl>
                      <div title={t("Records saved as drafts and awaiting submission.", "السجلات المحفوظة كمسودات وتنتظر الاعتماد.")}>
                        <dt>{t("Drafts", "المسودات")}</dt>
                        <dd>{card.drafts?.toLocaleString()}</dd>
                      </div>
                      <div title={card.metric.description}>
                        <dt>{card.metric.label}</dt>
                        <dd>{card.metric.value?.toLocaleString()}</dd>
                      </div>
                    </dl>
                    <a class="purchasing-card-link" href={path} title={card.description} onClick={(event) => {
                      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      route.go(path);
                    }}>
                      {card.linkLabel}<Icon name="chevronRight" size={18} />
                    </a>
                  </article>
                );
              })}
            </div>}
      </div>
    </section>
  );
}
