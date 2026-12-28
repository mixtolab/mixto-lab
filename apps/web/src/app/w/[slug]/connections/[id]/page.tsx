import { isAppError } from "@mixto/core";
import { CONNECTION_NAME_MAX_LENGTH } from "@mixto/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { InvalidateCacheByUrl } from "@/components/cache/invalidate-cache";
import { AgentOutputForm } from "@/components/connections/agent-output-form";
import { ConnectionCachePolicyForm } from "@/components/connections/cache-policy-form";
import { CatalogExplorer } from "@/components/connections/catalog-explorer";
import { ConnectionForm } from "@/components/connections/connection-form";
import { ConnectorIcon } from "@/components/connections/connector-icon";
import { DeleteConnection } from "@/components/connections/delete-connection";
import { QueryLimitsForm } from "@/components/connections/query-limits-form";
import { TestSaved } from "@/components/connections/test-saved";
import { FilesPanel } from "@/components/files/files-panel";
import { Forbidden } from "@/components/forbidden";
import { ResourcesPanel } from "@/components/resources/resources-panel";
import { cacheSettingsDto } from "@/lib/cache-api";
import { overviewViewOf, resourceOverviewViewOf } from "@/lib/file-api";
import { workspaceHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { getConnectionCacheSettings } from "@/server/cache-settings";
import { getConfig } from "@/server/config";
import { getConnection } from "@/server/connections";
import { toFormDefinition, toResourceForm, toUploadForm } from "@/server/connector-form";
import { getConnectionDeps, getConnectorRegistry } from "@/server/connectors";
import { getFileDeps, getResourceDeps } from "@/server/file-deps";
import { listFiles } from "@/server/files";
import { getCacheSettingsDeps } from "@/server/query-run-deps";
import { listResourceTables } from "@/server/resource-load";

export default async function ConnectionPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>;
}) {
  const { slug, id } = await params;
  const [ctx, t, tFiles, tResources, locale] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("connections"),
    getTranslations("files"),
    getTranslations("resources"),
    getLocale(),
  ]);
  if (!ctx.allowed("connection.manage"))
    return <Forbidden ctx={ctx} permission="connection.manage" />;
  const format = await getAppFormat(ctx.workspace);
  let detail: Awaited<ReturnType<typeof getConnection>>;
  try {
    detail = await getConnection(getConnectionDeps(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      connectionId: id,
    });
  } catch (error) {
    if (isAppError(error) && error.code === "not_found") notFound();
    throw error;
  }
  const manifest = getConnectorRegistry().get(detail.connectorId)?.manifest;
  const definition = manifest ? toFormDefinition(manifest, locale) : null;
  const uploadForm = manifest ? toUploadForm(manifest, locale) : null;
  // Una conexión de archivos muestra su pantalla de carga con lo que ya hay cargado.
  const overview =
    uploadForm !== null && detail.problem === null
      ? overviewViewOf(
          await listFiles(getFileDeps(), ctx.actor, {
            workspaceId: ctx.workspace.id,
            connectionId: detail.id,
          }),
        )
      : null;
  // Una conexión que carga recursos por sus opciones (una API) muestra sus tablas y su formulario.
  const resourceForm = manifest ? toResourceForm(manifest, locale) : null;
  const resources =
    resourceForm !== null && detail.problem === null
      ? resourceOverviewViewOf(
          await listResourceTables(getResourceDeps(), ctx.actor, {
            workspaceId: ctx.workspace.id,
            connectionId: detail.id,
          }),
        )
      : null;
  // La política de caché por defecto de la conexión: se lee aquí, con la pantalla, y no al abrirla.
  const cachePolicy = cacheSettingsDto.parse(
    await getConnectionCacheSettings(getCacheSettingsDeps(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      connectionId: id,
    }),
  );
  const base = workspaceHref(ctx.workspace.slug, "/connections");

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <Link href={base} className="text-body text-muted-foreground hover:text-foreground">
        {t("back")}
      </Link>
      <header className="flex items-center gap-3">
        <ConnectorIcon svg={manifest?.icon} />
        <div className="min-w-0">
          <h1 className="truncate text-title font-strong">{detail.name}</h1>
          <p className="text-body text-muted-foreground">
            {definition?.name ?? detail.connectorId}
            {" · "}
            {detail.lastTest ? (
              <span className={detail.lastTest.ok ? "text-success" : "text-danger"}>
                {detail.lastTest.ok ? t("testOk") : t("testFailed")} ·{" "}
                {format.dateTime(detail.lastTest.at, "medium", "short")}
              </span>
            ) : (
              t("neverTested")
            )}
          </p>
        </div>
      </header>

      {definition ? (
        <>
          {uploadForm && overview ? (
            <section className="flex min-w-0 flex-col gap-3" aria-labelledby="files-title">
              <h2 id="files-title" className="text-subtitle font-strong">
                {tFiles("title")}
              </h2>
              <FilesPanel
                slug={ctx.workspace.slug}
                connectionId={detail.id}
                extensions={uploadForm.extensions}
                fields={uploadForm.fields}
                initial={overview}
              />
            </section>
          ) : null}
          {resourceForm && resources ? (
            <section className="flex min-w-0 flex-col gap-3" aria-labelledby="resources-title">
              <h2 id="resources-title" className="text-subtitle font-strong">
                {tResources("title")}
              </h2>
              <ResourcesPanel
                slug={ctx.workspace.slug}
                connectionId={detail.id}
                fields={resourceForm.fields}
                initial={resources}
              />
            </section>
          ) : null}
          <ConnectionForm
            slug={ctx.workspace.slug}
            definition={definition}
            nameMaxLength={CONNECTION_NAME_MAX_LENGTH}
            saved={{
              id: detail.id,
              name: detail.name,
              config: detail.config,
              storedSecrets: detail.storedSecrets,
              problem: detail.problem,
            }}
          />
          {/* Lo guardado que no se puede leer tampoco se puede probar: primero se corrige. */}
          {detail.problem === null ? (
            <>
              <section className="flex flex-col gap-3">
                <h2 className="text-subtitle font-strong">{t("test.title")}</h2>
                <TestSaved slug={ctx.workspace.slug} connectionId={detail.id} />
              </section>
              {manifest?.capabilities.includes("catalog") ? (
                <section className="flex flex-col gap-3" aria-labelledby="catalog-title">
                  <h2 id="catalog-title" className="text-subtitle font-strong">
                    {t("catalog.title")}
                  </h2>
                  <CatalogExplorer slug={ctx.workspace.slug} connectionId={detail.id} />
                </section>
              ) : null}
            </>
          ) : null}
          <section className="flex flex-col gap-3">
            <h2 className="text-subtitle font-strong">{t("cache.title")}</h2>
            <ConnectionCachePolicyForm
              slug={ctx.workspace.slug}
              connectionId={detail.id}
              initial={cachePolicy}
            />
            <InvalidateCacheByUrl
              scope="connection"
              url={`/api/w/${encodeURIComponent(ctx.workspace.slug)}/connections/${encodeURIComponent(detail.id)}/cache/invalidate`}
            />
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="text-subtitle font-strong">{t("limits.title")}</h2>
            <QueryLimitsForm
              slug={ctx.workspace.slug}
              connectionId={detail.id}
              initial={detail.queryLimits}
            />
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="text-subtitle font-strong">{t("agentOutput.title")}</h2>
            <AgentOutputForm
              slug={ctx.workspace.slug}
              connectionId={detail.id}
              initial={{ level: detail.agentOutput, ...detail.agentSummary }}
              installation={getConfig().AGENT_DATA_OUTPUT_DEFAULT}
            />
          </section>
        </>
      ) : (
        <p role="status" className="text-body text-warning">
          {t("problems.unknown_connector")}
        </p>
      )}

      <section>
        <DeleteConnection slug={ctx.workspace.slug} connectionId={detail.id} name={detail.name} />
      </section>
    </div>
  );
}
