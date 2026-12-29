import { Database, LayoutDashboard, Plug, Plus, UserPlus } from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { buttonSecondary } from "@/components/forms/classes";
import { ActivityPanel } from "@/components/home/activity-panel";
import { DataPanel } from "@/components/home/data-panel";
import { FiguresProvider } from "@/components/home/figures";
import { KeyFigures } from "@/components/home/key-figures";
import { type HomePageRow, PagesPanel } from "@/components/home/pages-panel";
import { type ReviewItem, ReviewPanel } from "@/components/home/review-panel";
import { SamplePanel } from "@/components/home/sample-panel";
import { type NextStep, NextSteps, SourcesPanel, StepsPanel } from "@/components/home/start";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { type Stat, StatStrip } from "@/components/stat-strip";
import { buttonPrimary } from "@/components/state-panel";
import { datasetPageHref } from "@/lib/dataset-client";
import { dataLocale } from "@/lib/format";
import { partOfDay } from "@/lib/greeting";
import { workspaceHref } from "@/lib/nav";
import { pageHref } from "@/lib/page-href";
import { pageStatus } from "@/lib/page-status";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { toFormDefinition } from "@/server/connector-form";
import { getConnectorRegistry } from "@/server/connectors";
import {
  getHomeActivity,
  getHomeCounts,
  getHomeDatasets,
  getHomePageDetails,
  getHomeProgress,
  type HomeActivity,
} from "@/server/home";
import { getHomePages } from "@/server/home-pages";
import { getPageDeps } from "@/server/page-api";
import { favoritePageIds } from "@/server/page-favorites";
import { sampleConnectorId } from "@/server/sample/connector";

/** How many rows each list of the home shows. */
const SHOWN = 6;
/** And how many of each kind of thing to review. */
const REVIEWED = 4;

const capital = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/**
 * Workspace home (ADR 0306): the figures of its pages, what there is to open, what needs someone
 * and what was done lately. While there is no page, it is where to start.
 */
export default async function WorkspaceHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t, locale] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("home"),
    getLocale(),
  ]);
  const deps = getPageDeps();
  const { db } = deps;
  const { workspace, actor } = ctx;
  const now = new Date();
  const editor = ctx.allowed("page.edit");
  const canView = ctx.allowed("page.view");
  const canQuery = ctx.allowed("query.edit");
  const canConnect = ctx.allowed("connection.manage");
  const canInvite = ctx.allowed("member.manage");
  const [progress, counts, home, datasets, activity, format] = await Promise.all([
    getHomeProgress(db, actor, workspace.id),
    getHomeCounts(db, actor, workspace.id),
    canView
      ? favoritePageIds(db, actor, workspace.id).then(async (favorites) => ({
          favorites,
          ...(await getHomePages(deps, actor, workspace.id, favorites, SHOWN)),
        }))
      : null,
    getHomeDatasets(db, actor, workspace.id, now),
    getHomeActivity(db, actor, workspace.id, SHOWN),
    getAppFormat(workspace),
  ]);
  const pages = home?.pages ?? [];
  const shown = home?.shown ?? { all: [], favorites: [], unpublished: [] };
  const byId = new Map(pages.map((page) => [page.id, page]));
  const listed = [...new Set(Object.values(shown).flat())].flatMap((id) => byId.get(id) ?? []);
  const details = await getHomePageDetails(
    db,
    actor,
    workspace.id,
    listed.map((page) => page.id),
  );
  const hrefOf = (path: string) => workspaceHref(workspace.slug, path);
  const openHref = (page: (typeof pages)[number]) =>
    page.published === null ? hrefOf(`/pages/${page.id}`) : pageHref(workspace.slug, page.slug);

  const firstName = ctx.viewer.name.trim().split(/\s+/)[0] ?? ctx.viewer.name;
  const header = (
    <PageHeader
      title={t(`greeting.${partOfDay(now, workspace.timezone)}`, { name: firstName })}
      subtitle={t("today", {
        weekday: capital(format.date(now, "weekday")),
        date: format.date(now, "long"),
        workspace: workspace.name,
      })}
      actions={
        <>
          {canInvite ? (
            <span className="contents max-sm:hidden">
              <Link href={hrefOf("/settings/members")} className={buttonSecondary}>
                <UserPlus aria-hidden className="size-4" />
                {t("invite")}
              </Link>
            </span>
          ) : null}
          {canConnect ? (
            <Link href={hrefOf("/connections/new")} className={buttonSecondary}>
              <Plug aria-hidden className="size-4" />
              {t("connect")}
            </Link>
          ) : null}
          {editor && pages.length > 0 ? (
            <Link href={hrefOf("/pages/new")} className={buttonPrimary}>
              <Plus aria-hidden className="size-4" />
              {t("newPage")}
            </Link>
          ) : null}
        </>
      }
    />
  );

  const registry = getConnectorRegistry();
  if (pages.length === 0) {
    const upload = sampleConnectorId(registry);
    const states = {
      connect: { allowed: canConnect, done: progress.hasConnections === true },
      query: { allowed: canQuery, done: progress.hasDatasets === true },
      page: { allowed: editor, done: progress.hasPages === true },
    };
    // Whoever can do the three steps gets them done with invented data (ADR 0304).
    const offersSample = canConnect && canQuery && editor && upload !== undefined;
    return (
      <div className="flex flex-col gap-4">
        {header}
        <div
          className={`grid items-start gap-4 ${canConnect ? "lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]" : ""}`}
        >
          {canConnect ? (
            <div className="enter-block">
              <SourcesPanel
                slug={workspace.slug}
                upload={upload}
                connectors={registry
                  .list()
                  .filter((manifest) => manifest.id !== upload)
                  .map((manifest) => ({
                    id: manifest.id,
                    name: toFormDefinition(manifest, locale).name,
                    icon: manifest.icon,
                    family: manifest.family,
                  }))}
              />
            </div>
          ) : null}
          <div className="enter-block flex min-w-0 flex-col gap-4">
            {offersSample ? <SamplePanel slug={workspace.slug} /> : null}
            {canView && !editor ? (
              <Panel title={t("pages.title")}>
                <p className="border-t px-4 py-6 text-body text-muted-foreground">
                  {t("pages.empty")}
                </p>
              </Panel>
            ) : null}
            <StepsPanel slug={workspace.slug} states={states} />
          </div>
        </div>
      </div>
    );
  }

  const rows: HomePageRow[] = listed.map((page) => ({
    id: page.id,
    slug: page.slug,
    name: page.name,
    icon: page.icon,
    href: openHref(page),
    status: pageStatus(page),
    favorite: home?.favorites.has(page.id) === true,
    people: details.get(page.id)?.people ?? [],
  }));
  const leads = Object.fromEntries(home?.leads ?? []);
  // The strip is that of the first page of the list that has several figures: a favorite, if any.
  const main = shown.all.find((id) => (leads[id]?.count ?? 0) > 1);
  const mainPage = main === undefined ? undefined : byId.get(main);

  const small = "size-3.5";
  const stats: Stat[] = [
    { key: "pages", value: pages.length, icon: <LayoutDashboard aria-hidden className={small} /> },
    { key: "datasets", value: counts.datasets, icon: <Database aria-hidden className={small} /> },
    { key: "connections", value: counts.connections, icon: <Plug aria-hidden className={small} /> },
  ].flatMap(({ key, value, icon }) =>
    value === null
      ? []
      : [
          {
            key,
            label: t(`stats.${key as "pages" | "datasets" | "connections"}`),
            value: format.number(value),
            icon,
          },
        ],
  );

  const stopped: ReviewItem[] = datasets
    .filter((one) => one.state !== "ok")
    .slice(0, REVIEWED)
    .map((one) => ({
      id: one.id,
      href: datasetPageHref(workspace.slug, one.id),
      text: t(one.state === "late" ? "review.late" : "review.failed", { name: one.name }),
      detail: one.readAt === null ? null : format.relative(one.readAt, now),
      person: null,
      tone: one.state === "late" ? "warning" : "danger",
    }));
  const unpublished: ReviewItem[] = !editor
    ? []
    : shown.unpublished.slice(0, REVIEWED).flatMap((id) => {
        const page = byId.get(id);
        const detail = details.get(id);
        if (page === undefined) return [];
        const draft = page.published === null;
        return [
          {
            id,
            href: hrefOf(`/pages/${id}`),
            text: t(draft ? "review.draft" : "review.changes", { name: page.name }),
            detail: detail ? format.relative(detail.updatedAt, now) : null,
            person: detail?.people[0] ?? null,
            tone: draft ? ("neutral" as const) : ("warning" as const),
          },
        ];
      });
  const next: NextStep[] =
    pages.length > 1
      ? []
      : [
          ...(canConnect ? [{ key: "connect" as const, href: hrefOf("/connections/new") }] : []),
          ...(editor ? [{ key: "page" as const, href: hrefOf("/pages/new") }] : []),
          ...(canInvite ? [{ key: "invite" as const, href: hrefOf("/settings/members") }] : []),
        ];
  const targetHref = (item: HomeActivity) =>
    item.action.startsWith("dataset.")
      ? datasetPageHref(workspace.slug, item.target.id)
      : item.action.startsWith("connection.")
        ? hrefOf(`/connections/${item.target.id}`)
        : hrefOf(`/pages/${item.target.id}`);

  return (
    <FiguresProvider
      slug={workspace.slug}
      leads={leads}
      fallbackLocale={workspace.locale}
      environment={{
        locale: dataLocale(workspace),
        timeZone: workspace.timezone,
        currency: workspace.currency,
        weekStart: workspace.weekStart,
      }}
    >
      <div className="flex flex-col gap-4">
        {header}
        <div className="enter-block">
          {main !== undefined && mainPage !== undefined ? (
            <KeyFigures
              pageId={main}
              name={mainPage.name}
              href={openHref(mainPage)}
              count={leads[main]?.count ?? 0}
            />
          ) : (
            <StatStrip label={t("stats.label")} stats={stats} />
          )}
        </div>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
          <div className="enter-block flex min-w-0 flex-col gap-4">
            <PagesPanel
              rows={rows}
              shown={shown}
              counts={{
                all: pages.length,
                favorites: pages.filter((page) => home?.favorites.has(page.id)).length,
                unpublished: editor
                  ? pages.filter((page) => pageStatus(page) !== "published").length
                  : 0,
              }}
              editor={editor}
              allHref={hrefOf("/pages")}
            />
            {canQuery ? (
              <DataPanel
                slug={workspace.slug}
                datasets={datasets.slice(0, SHOWN)}
                drawingOf={(id) => registry.get(id)?.manifest}
                format={format}
                now={now}
              />
            ) : null}
          </div>
          <div className="enter-block flex min-w-0 flex-col gap-4">
            {next.length === 0 ? null : <NextSteps steps={next} />}
            <ReviewPanel
              stopped={stopped}
              unpublished={unpublished}
              pageIds={shown.all}
              pages={shown.all.flatMap((id) => {
                const page = byId.get(id);
                return page === undefined ? [] : [{ id, name: page.name, href: openHref(page) }];
              })}
            />
            {activity.length === 0 ? null : (
              <ActivityPanel
                items={activity}
                hrefOf={targetHref}
                auditHref={ctx.allowed("audit.view") ? hrefOf("/settings/audit") : null}
                format={format}
                now={now}
              />
            )}
          </div>
        </div>
      </div>
    </FiguresProvider>
  );
}
