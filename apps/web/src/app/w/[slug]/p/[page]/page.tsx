import { createLogger, isAppError } from "@mixto/core";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { buttonSecondary, StatePanel } from "@/components/state-panel";
import { GridStyle } from "@/components/viewer/grid-style";
import { PageViewer } from "@/components/viewer/page-viewer";
import { dataLocale } from "@/lib/format";
import { workspaceHref } from "@/lib/nav";
import { gridCss } from "@/lib/viewer/grid-css";
import { queryFrom, resolveVariables } from "@/lib/viewer/variables-resolve";
import { getWorkspaceContext } from "@/server/access";
import { getConfig } from "@/server/config";
import { getPageDeps } from "@/server/page-api";
import { readPagePreference } from "@/server/page-preference";
import { findPageIdBySlug, loadViewerPage, type ViewerResult } from "@/server/page-viewer";
import { NONCE_HEADER } from "@/server/security-headers";

/** El visor de una página publicada (ADR 0166). La dirección trae sus variables (ADR 0178). */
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
    // La preferencia es la de quien mira. Si no puede ver la página, `loadViewerPage` lo dice.
    const preference = await readPagePreference(deps.db, ctx.actor, target);
    result = await loadViewerPage(deps, ctx.actor, target, (published) =>
      resolveVariables(published, { query, preference }),
    );
  } catch (error) {
    if (isAppError(error) && error.code === "not_found") notFound();
    throw error;
  }
  const t = await getTranslations("viewer");
  const edit = ctx.allowed("page.edit") ? (
    <Link className={buttonSecondary} href={workspaceHref(ctx.workspace.slug, `/pages/${pageId}`)}>
      {t("edit")}
    </Link>
  ) : null;
  if (result.kind !== "published") {
    return (
      <StatePanel
        title={result.name}
        body={t(result.kind)}
        role={result.kind === "broken" ? "alert" : "status"}
        action={edit}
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
  return (
    <>
      <GridStyle css={gridCss(result.view.widgets)} nonce={nonce} />
      <PageViewer
        key={result.view.versionId}
        actions={edit}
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
      />
    </>
  );
}
