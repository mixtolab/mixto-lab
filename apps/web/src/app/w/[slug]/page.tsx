import { tintOf } from "@mixto/widgets-kit/tint";
import { Database, LayoutDashboard, Plug, Plus, UserPlus } from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { ConnectorIcon } from "@/components/connections/connector-icon";
import { buttonSecondary } from "@/components/forms/classes";
import { ActivityPanel } from "@/components/home/activity-panel";
import { FiguresProvider } from "@/components/home/figures";
import { HomeBoard } from "@/components/home/home-board";
import type { HomePageRow } from "@/components/home/page-list";
import { SamplePanel } from "@/components/home/sample-panel";
import { type NextStep, NextSteps, SourcesPanel, StepsPanel } from "@/components/home/start";
import type { Todo } from "@/components/home/todo";
import { PageHeader } from "@/components/page-header";
import { PageTile } from "@/components/page-tile";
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
/** And how many things done by the team. */
const TOLD = 4;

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
    getHomeActivity(db, actor, workspace.id, TOLD),
    getAppFormat(workspace),
  ]);
  const pages = home?.pages ?? [];
  const shown = home?.shown ?? { all: [], unpublished: [] };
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
  const title = t(`greeting.${partOfDay(now, workspace.timezone)}`, { name: firstName });
  const actions = (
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
        <PageHeader
          title={title}
          subtitle={canConnect || editor ? t("emptySubtitle") : null}
          actions={actions}
        />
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

  const rows: HomePageRow[] = shown.all.flatMap((id) => {
    const page = byId.get(id);
    if (page === undefined) return [];
    const saved = details.get(id);
    return [
      {
        id,
        slug: page.slug,
        name: page.name,
        icon: page.icon,
        href: openHref(page),
        status: pageStatus(page),
        favorite: home?.favorites.has(id) === true,
        detail:
          saved === undefined
            ? page.folder
            : t(saved.person === null ? "pages.saved" : "pages.savedBy", {
                when: format.relative(saved.savedAt, now),
                person: saved.person ?? "",
              }),
      },
    ];
  });
  const leads = Object.fromEntries(home?.leads ?? []);
  // The page in sight is the first of the list with several figures: a favorite, if any.
  const first =
    shown.all.find((id) => (leads[id]?.count ?? 0) > 1) ??
    shown.all.find((id) => leads[id] !== undefined) ??
    null;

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

  const stopped = datasets
    .filter((one) => one.state !== "ok")
    .map((one): Todo => {
      const manifest = one.connection ? registry.get(one.connection.connectorId)?.manifest : null;
      const failed = one.state === "failed";
      return {
        key: `data ${one.id} ${one.readAt?.getTime() ?? 0}`,
        icon: (
          <ConnectorIcon
            svg={manifest?.icon}
            family={manifest?.family}
            tint={tintOf(one.connection?.connectorId ?? one.id)}
          />
        ),
        title: t(failed ? "todo.failed" : "todo.late", { name: one.name }),
        detail:
          one.readAt === null
            ? t("todo.neverRead")
            : t("todo.lastRead", { when: format.relative(one.readAt, now) }),
        href: datasetPageHref(workspace.slug, one.id),
        go: t("todo.seeData"),
        // Only a saved copy is read from here; a live one is read by whoever opens its page.
        ...(one.saved
          ? {
              act: {
                kind: "refresh" as const,
                datasetId: one.id,
                label: t(failed ? "todo.retry" : "todo.refresh"),
                busy: t("todo.reading"),
                failed: t("todo.readFailed"),
              },
            }
          : {}),
      };
    });
  const unpublished = shown.unpublished.flatMap((id): Todo[] => {
    const page = byId.get(id);
    const saved = details.get(id);
    if (page === undefined || saved === undefined) return [];
    const draft = page.published === null;
    const when = format.relative(saved.savedAt, now);
    return [
      {
        key: `page ${id} ${saved.number}`,
        icon: <PageTile slug={page.slug} icon={page.icon} large />,
        title: t(draft ? "todo.draft" : "todo.changes", { name: page.name }),
        detail: t(saved.person === null ? "pages.saved" : "pages.savedBy", {
          when,
          person: saved.person ?? "",
        }),
        href: hrefOf(`/pages/${id}`),
        go: t(draft ? "todo.resume" : "todo.seeChanges"),
        ...(draft
          ? {}
          : {
              act: {
                kind: "publish" as const,
                pageId: id,
                versionId: saved.versionId,
                number: saved.number,
                label: t("todo.publish"),
                busy: t("todo.publishing"),
                failed: t("todo.publishFailed"),
              },
            }),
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
      <HomeBoard
        slug={workspace.slug}
        title={title}
        actions={actions}
        rows={rows}
        leads={leads}
        first={first}
        todos={[...stopped, ...unpublished]}
        editor={editor}
        allHref={hrefOf("/pages")}
        fallback={<StatStrip label={t("stats.label")} stats={stats} />}
      >
        {next.length === 0 ? null : <NextSteps steps={next} />}
        {activity.length === 0 ? null : (
          <ActivityPanel
            items={activity}
            hrefOf={targetHref}
            auditHref={ctx.allowed("audit.view") ? hrefOf("/settings/audit") : null}
            format={format}
            now={now}
          />
        )}
      </HomeBoard>
    </FiguresProvider>
  );
}
