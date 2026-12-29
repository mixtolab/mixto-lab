import { Database, LayoutDashboard, Plug, Table2 } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonSecondary } from "@/components/forms/classes";
import { SamplePanel } from "@/components/home/sample-panel";
import { PageHeader } from "@/components/page-header";
import { PageTile } from "@/components/page-tile";
import { Panel } from "@/components/panel";
import { StatStrip } from "@/components/stat-strip";
import { buttonPrimary } from "@/components/state-panel";
import { datasetPageHref } from "@/lib/dataset-client";
import { workspaceHref } from "@/lib/nav";
import { pageHref } from "@/lib/page-href";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { getConnectorRegistry } from "@/server/connectors";
import { datasetList, getDatasetDeps } from "@/server/dataset-api";
import { getDb } from "@/server/db";
import { getHomeCounts, getHomeProgress } from "@/server/home";
import { listPages } from "@/server/pages";
import { sampleConnectorId } from "@/server/sample/connector";

const STEPS = [
  { key: "connect", Icon: Plug, path: "/connections" },
  { key: "query", Icon: Table2, path: "/datasets" },
  { key: "page", Icon: LayoutDashboard, path: "/pages" },
] as const;

/** How many rows each card of the home shows. */
const SHOWN = 6;

const linkClass =
  "self-start text-body font-emphasis text-primary underline-offset-4 hover:underline focus-visible:underline";

const rowClass =
  "flex min-h-12 items-center gap-3 border-t px-4 py-2 text-body hover:bg-accent hover:text-accent-foreground";

/**
 * Workspace home: its figures, the steps to leave it ready and what there is to open. Each step
 * leads to its screen if the person can use it; with what is done, it is checked and its link leads
 * to the list.
 */
export default async function WorkspaceHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("home")]);
  const db = getDb();
  const canQuery = ctx.allowed("query.edit");
  const canView = ctx.allowed("page.view");
  const [progress, counts, pages, datasets, format] = await Promise.all([
    getHomeProgress(db, ctx.actor, ctx.workspace.id),
    getHomeCounts(db, ctx.actor, ctx.workspace.id),
    canView ? listPages({ db }, ctx.actor, ctx.workspace.id) : [],
    canQuery
      ? datasetList(getDatasetDeps(), { actor: ctx.actor, workspaceId: ctx.workspace.id }, {})
      : null,
    getAppFormat(ctx.workspace),
  ]);
  const published = pages.filter((page) => page.published !== null);
  const recent = datasets
    ?.toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, SHOWN);
  const states = {
    connect: {
      allowed: ctx.allowed("connection.manage"),
      done: progress.hasConnections === true,
    },
    query: { allowed: canQuery, done: progress.hasDatasets === true },
    page: { allowed: ctx.allowed("page.edit"), done: progress.hasPages === true },
  } as const;

  // Whoever has no page yet and can do the three steps gets them done with invented data (ADR 0304).
  const offersSample =
    progress.hasPages === false &&
    states.connect.allowed &&
    states.query.allowed &&
    states.page.allowed &&
    sampleConnectorId(getConnectorRegistry()) !== undefined;

  const icon = "size-3.5";
  const stats = [
    ...(counts.connections === null
      ? []
      : [
          {
            key: "connections",
            label: t("stats.connections"),
            value: format.number(counts.connections),
            icon: <Plug aria-hidden className={icon} />,
          },
        ]),
    ...(counts.datasets === null
      ? []
      : [
          {
            key: "datasets",
            label: t("stats.datasets"),
            value: format.number(counts.datasets),
            icon: <Database aria-hidden className={icon} />,
          },
        ]),
    ...(canView
      ? [
          {
            key: "pages",
            label: t("stats.pages"),
            value: format.number(published.length),
            icon: <LayoutDashboard aria-hidden className={icon} />,
          },
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("welcome", { workspace: ctx.workspace.name })}
        subtitle={t("intro")}
        actions={
          <>
            {ctx.allowed("connection.manage") ? (
              <Link
                href={workspaceHref(ctx.workspace.slug, "/connections/new")}
                className={`${buttonSecondary} shadow-raised`}
              >
                {t("newConnection")}
              </Link>
            ) : null}
            {canQuery ? (
              <Link
                href={workspaceHref(ctx.workspace.slug, "/datasets/new")}
                className={offersSample ? `${buttonSecondary} shadow-raised` : buttonPrimary}
              >
                {t("newDataset")}
              </Link>
            ) : null}
          </>
        }
      />

      {offersSample ? <SamplePanel slug={ctx.workspace.slug} /> : null}

      <StatStrip label={t("stats.label")} stats={stats} />

      <Panel title={t("stepsTitle")}>
        <ol className="grid border-t lg:grid-cols-3">
          {STEPS.map(({ key, Icon, path }, index) => {
            const { allowed, done } = states[key];
            const badge = done ? t("done") : null;
            return (
              <li
                key={key}
                data-step={key}
                data-done={done}
                className="flex flex-col gap-2 border-b px-4 py-3.5 last:border-b-0 lg:border-r lg:border-b-0 lg:last:border-r-0"
              >
                <div className="flex items-center gap-2">
                  <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-theme bg-muted text-muted-foreground">
                    <Icon aria-hidden className="size-4" />
                  </span>
                  <h3 className="min-w-0 flex-1 text-body font-strong">
                    <span className="text-muted-foreground">{index + 1}. </span>
                    {t(`steps.${key}.title`)}
                  </h3>
                  {badge === null ? null : (
                    <span className="rounded-theme border px-2 py-0.5 text-caption text-muted-foreground">
                      {badge}
                    </span>
                  )}
                </div>
                <p className="text-body text-muted-foreground">{t(`steps.${key}.body`)}</p>
                {allowed ? (
                  <Link
                    href={workspaceHref(ctx.workspace.slug, done ? path : `${path}/new`)}
                    className={`${linkClass} mt-auto`}
                  >
                    {t(done ? `steps.${key}.review` : `steps.${key}.action`)}
                  </Link>
                ) : (
                  <p className="text-body text-muted-foreground">{t("restricted")}</p>
                )}
              </li>
            );
          })}
        </ol>
      </Panel>

      {/* The two cards of a row are the same height (ADR 0240). */}
      <div className={`grid gap-4 ${canView && recent ? "lg:grid-cols-[1.55fr_1fr]" : ""}`}>
        {canView ? (
          <Panel title={t("pages.title")}>
            {published.length === 0 ? (
              <p className="border-t px-4 py-6 text-body text-muted-foreground">
                {t("pages.empty")}
              </p>
            ) : (
              <ul>
                {published.slice(0, SHOWN).map((page) => (
                  <li key={page.id}>
                    <Link href={pageHref(ctx.workspace.slug, page.slug)} className={rowClass}>
                      <PageTile slug={page.slug} large />
                      <span className="min-w-0 flex-1 truncate font-emphasis">{page.name}</span>
                      {page.folder ? (
                        <span className="shrink-0 text-caption text-muted-foreground">
                          {page.folder}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        ) : null}

        {recent ? (
          <Panel title={t("recent.title")}>
            {recent.length === 0 ? (
              <p className="border-t px-4 py-6 text-body text-muted-foreground">
                {t("recent.empty")}
              </p>
            ) : (
              <ul>
                {recent.map((dataset) => (
                  <li key={dataset.id}>
                    <Link href={datasetPageHref(slug, dataset.id)} className={rowClass}>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-emphasis">{dataset.name}</span>
                        <span className="block truncate text-caption text-muted-foreground">
                          {dataset.connectionName ?? t("recent.savedSources")}
                        </span>
                      </span>
                      <span className="shrink-0 text-caption text-muted-foreground">
                        {format.dateTime(new Date(dataset.updatedAt), "medium", "short")}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        ) : null}
      </div>
    </div>
  );
}
