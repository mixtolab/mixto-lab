import { breakpointScale, createLogger, isAppError } from "@mixto/core";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { PageEditor } from "@/components/pages/page-editor";
import { GridStyle } from "@/components/viewer/grid-style";
import { PageViewer } from "@/components/viewer/page-viewer";
import { dataLocale } from "@/lib/format";
import { workspaceHref } from "@/lib/nav";
import { writeDocument } from "@/lib/page-editor/document";
import { gridCss } from "@/lib/viewer/grid-css";
import { queryFrom, resolveVariables } from "@/lib/viewer/variables-resolve";
import { getWorkspaceContext } from "@/server/access";
import { getConfig } from "@/server/config";
import { getDataModelDeps } from "@/server/data-model-api";
import { getDatasetDeps } from "@/server/dataset-api";
import { getPageDeps } from "@/server/page-api";
import {
  editorDatasets,
  editorModels,
  editorWidgetTypes,
  pageJsonSchema,
} from "@/server/page-editor";
import { loadDraftPage } from "@/server/page-viewer";
import { getPage, getPageVersion, listPageVersions } from "@/server/pages";
import { NONCE_HEADER } from "@/server/security-headers";
import { getWidgetRegistry } from "@/server/widgets";

/** El nombre del contenedor con el que la vista previa decide su disposición. */
const PREVIEW_CONTAINER = "preview";

/**
 * La página publicada decide su disposición por el ancho de la ventana; la vista previa solo tiene
 * el espacio que le deja la galería. Con los mismos anchos mostraría la de teléfono en un
 * computador, así que pasa a la de escritorio antes (ADR 0236).
 */
const PREVIEW_BREAKPOINTS = { tablet: breakpointScale.sm, desktop: breakpointScale.sm };

/** El editor de una página (tarea 21 de F2, ADR 0236). La dirección trae las variables de la vista previa. */
export default async function PageEditorRoute({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; pageId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug, pageId } = await params;
  const query = queryFrom(await searchParams);
  const ctx = await getWorkspaceContext(slug);
  if (!ctx.allowed("page.edit")) return <Forbidden ctx={ctx} permission="page.edit" />;
  const deps = getPageDeps();
  const target = { workspaceId: ctx.workspace.id, pageId };
  const read = async () => {
    const page = await getPage(deps, ctx.actor, target);
    const versions = await listPageVersions(deps, ctx.actor, target);
    const latest = versions[0];
    if (!latest) notFound();
    const at = { ...target, versionId: latest.id };
    const [version, draft, datasets, models] = await Promise.all([
      getPageVersion(deps, ctx.actor, at),
      loadDraftPage(deps, ctx.actor, at, (document) => resolveVariables(document, { query })),
      editorDatasets(getDatasetDeps(), ctx.actor, ctx.workspace.id),
      editorModels(getDataModelDeps(), ctx.actor, ctx.workspace.id),
    ]);
    return { page, versions, version, draft, datasets, models };
  };
  let data: Awaited<ReturnType<typeof read>>;
  try {
    data = await read();
  } catch (error) {
    if (isAppError(error) && error.code === "not_found") notFound();
    throw error;
  }
  const { page, versions, version, draft, datasets, models } = data;
  if (draft.kind === "published" && draft.errors.length > 0) {
    const logger = createLogger({ level: getConfig().LOG_LEVEL });
    for (const { widget, error } of draft.errors) {
      logger.error("viewer.widget_check_failed", { pageId, widget, error });
    }
  }
  const [t, nonce] = await Promise.all([
    getTranslations("pages.editor"),
    headers().then((h) => h.get(NONCE_HEADER) ?? undefined),
  ]);

  const preview =
    draft.kind === "published" ? (
      <div className="@container/preview">
        <GridStyle
          css={gridCss(draft.view.widgets, PREVIEW_CONTAINER, PREVIEW_BREAKPOINTS)}
          nonce={nonce}
        />
        <PageViewer
          key={draft.view.versionId}
          page={draft.view}
          fallbackLocale={ctx.workspace.locale}
          environment={{
            locale: dataLocale(ctx.workspace),
            timeZone: ctx.workspace.timezone,
            currency: ctx.workspace.currency,
            weekStart: ctx.workspace.weekStart,
          }}
          dataUrl={`/api/w/${ctx.workspace.slug}/pages/${pageId}/versions/${version.id}/data`}
          stateUrl={null}
          pagesPath={workspaceHref(ctx.workspace.slug, "/p/")}
        />
      </div>
    ) : (
      <p role="alert">{t("previewBroken")}</p>
    );

  return (
    <PageEditor
      key={page.id}
      slug={ctx.workspace.slug}
      owner={ctx.actor.userId}
      page={{ id: page.id, name: page.name, slug: page.slug }}
      initial={{
        text: writeDocument(version.document),
        number: version.number,
        versionId: version.id,
      }}
      versions={versions.map((v) => ({
        id: v.id,
        number: v.number,
        createdAt: v.createdAt.toISOString(),
        author: v.author?.name ?? null,
        published: v.published,
      }))}
      sources={{
        pageSchema: pageJsonSchema(),
        widgets: editorWidgetTypes(getWidgetRegistry()),
        datasets,
      }}
      models={models}
      formatLocale={{ data: dataLocale(ctx.workspace), space: ctx.workspace.locale }}
      previewNumber={version.number}
      preview={preview}
    />
  );
}
