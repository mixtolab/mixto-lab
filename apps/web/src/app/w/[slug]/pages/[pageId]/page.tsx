import { createLogger, isAppError } from "@mixto/core";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getLocale } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { PageEditor } from "@/components/pages/page-editor";
import { dataLocale } from "@/lib/format";
import { writeDocument } from "@/lib/page-editor/document";
import { queryFrom, resolveVariables } from "@/lib/viewer/variables-resolve";
import { getWorkspaceContext } from "@/server/access";
import { getBringFiles } from "@/server/bring-deps";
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

/** The editor of a page (F2 task 21, ADR 0236). The address brings the preview variables. */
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
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;

  return (
    <PageEditor
      key={page.id}
      slug={ctx.workspace.slug}
      prepares={{
        uses: ctx.allowed("query.use"),
        queries: ctx.allowed("query.edit"),
        connections: ctx.allowed("connection.manage"),
        files:
          ctx.allowed("query.edit") && ctx.allowed("connection.manage")
            ? getBringFiles(await getLocale())
            : null,
      }}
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
      preview={{
        view: draft.kind === "published" ? draft.view : null,
        versionId: version.id,
        environment: {
          locale: dataLocale(ctx.workspace),
          timeZone: ctx.workspace.timezone,
          currency: ctx.workspace.currency,
          weekStart: ctx.workspace.weekStart,
        },
        fallbackLocale: ctx.workspace.locale,
        nonce,
      }}
    />
  );
}
