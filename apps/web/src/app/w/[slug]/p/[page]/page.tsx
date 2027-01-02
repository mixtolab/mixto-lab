import { createLogger, isAppError } from "@mixto/core";
import { Pencil } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { buttonPrimary, StatePanel } from "@/components/state-panel";
import { AnalystPanel, AskButton } from "@/components/viewer/analyst-panel";
import { ICON_ON_PHONE } from "@/components/viewer/bar-classes";
import { FavoritePage } from "@/components/viewer/favorite-page";
import { GridStyle } from "@/components/viewer/grid-style";
import { PageViewer } from "@/components/viewer/page-viewer";
import { SharePage } from "@/components/viewer/share-page";
import { dataLocale } from "@/lib/format";
import { workspaceHref } from "@/lib/nav";
import { gridCss } from "@/lib/viewer/grid-css";
import { queryFrom, resolveVariables } from "@/lib/viewer/variables-resolve";
import { getWorkspaceContext } from "@/server/access";
import { getAnalystSettings } from "@/server/analyst-settings";
import { getConfig } from "@/server/config";
import { getPageDeps } from "@/server/page-api";
import { favoritePageIds } from "@/server/page-favorites";
import { readPagePreference } from "@/server/page-preference";
import { findPageIdBySlug, loadViewerPage, type ViewerResult } from "@/server/page-viewer";
import { NONCE_HEADER } from "@/server/security-headers";

/** The viewer of a published page (ADR 0166). The address brings its variables (ADR 0178). */
export default async function ViewerRoute({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; page: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug, page } = await params;
  const query = queryFrom(await searchParams);
  const ctx = await getWorkspaceContext(slug);
  if (!ctx.allowed("page.view")) return <Forbidden ctx={ctx} permission="page.view" />;
  const deps = getPageDeps();
  let pageId: string;
  let result: ViewerResult;
  try {
    pageId = await findPageIdBySlug(deps.db, ctx.workspace.id, page);
    const target = { workspaceId: ctx.workspace.id, pageId };
    // The preference is that of whoever looks. If they cannot see the page, `loadViewerPage` says
    // so.
    const preference = await readPagePreference(deps.db, ctx.actor, target);
    result = await loadViewerPage(deps, ctx.actor, target, (published) =>
      resolveVariables(published, { query, preference }),
    );
  } catch (error) {
    if (isAppError(error) && error.code === "not_found") notFound();
    throw error;
  }
  const t = await getTranslations("viewer");
  const editHref = ctx.allowed("page.edit")
    ? workspaceHref(ctx.workspace.slug, `/pages/${pageId}`)
    : null;
  if (result.kind !== "published") {
    return (
      <StatePanel
        title={result.name}
        body={t(result.kind)}
        role={result.kind === "broken" ? "alert" : "status"}
        action={
          editHref === null ? null : (
            <Link className={buttonPrimary} href={editHref}>
              {t("edit")}
            </Link>
          )
        }
      />
    );
  }
  if (result.errors.length > 0) {
    const logger = createLogger({ level: getConfig().LOG_LEVEL });
    for (const { widget, error } of result.errors) {
      logger.error("viewer.widget_check_failed", { pageId, widget, error });
    }
  }
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  // The analyst is shown only when the workspace set its model up and the page has data to read.
  const read = result.view.widgets.filter((w) => w.hasData).map((w) => w.id);
  const analyst =
    read.length > 0 &&
    ctx.allowed("agent.use") &&
    (await getAnalystSettings(deps.db, ctx.workspace.id)) !== null
      ? {
          url: `/api/w/${ctx.workspace.slug}/pages/${pageId}/analyst`,
          versionId: result.view.versionId,
          widgets: read,
          variables: Object.fromEntries(result.view.variables.map((v) => [v.name, v.value])),
        }
      : null;
  return (
    <>
      <GridStyle css={gridCss(result.view.widgets)} nonce={nonce} />
      <PageViewer
        key={result.view.versionId}
        mark={
          <FavoritePage
            key={pageId}
            url={`/api/w/${ctx.workspace.slug}/pages/${pageId}/favorite`}
            favorite={(await favoritePageIds(deps.db, ctx.actor, ctx.workspace.id)).has(pageId)}
          />
        }
        actions={
          <>
            <SharePage />
            {analyst ? <AskButton /> : null}
            {editHref === null ? null : (
              <Link className={`${buttonPrimary} ${ICON_ON_PHONE}`} href={editHref}>
                <Pencil aria-hidden className="size-4 md:hidden" />
                <span className="max-md:sr-only">{t("edit")}</span>
              </Link>
            )}
          </>
        }
        fallbackLocale={ctx.workspace.locale}
        page={result.view}
        environment={{
          locale: dataLocale(ctx.workspace),
          timeZone: ctx.workspace.timezone,
          currency: ctx.workspace.currency,
          weekStart: ctx.workspace.weekStart,
        }}
        dataUrl={`/api/w/${ctx.workspace.slug}/pages/${pageId}/data`}
        imagesUrl={`/api/w/${ctx.workspace.slug}/pages/${pageId}/images`}
        stateUrl={`/api/w/${ctx.workspace.slug}/pages/${pageId}/state`}
        openUrl={`/api/w/${ctx.workspace.slug}/pages/${pageId}/opened`}
      >
        {/* Other filters are another view: what was said about the last one does not stay. */}
        {analyst ? (
          <AnalystPanel
            key={`${analyst.versionId}${JSON.stringify(analyst.variables)}`}
            {...analyst}
          />
        ) : null}
      </PageViewer>
    </>
  );
}
