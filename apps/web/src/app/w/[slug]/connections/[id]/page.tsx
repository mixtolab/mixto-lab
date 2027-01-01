import { isAppError } from "@mixto/core";
import { CONNECTION_NAME_MAX_LENGTH } from "@mixto/db";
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
import { FormPanel } from "@/components/form-panel";
import { PageHeader } from "@/components/page-header";
import { ResourcesPanel } from "@/components/resources/resources-panel";
import { StatusChip } from "@/components/status-chip";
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
  // A file connection shows its load screen with what is already loaded.
  const overview =
    uploadForm !== null && detail.problem === null
      ? overviewViewOf(
          await listFiles(getFileDeps(), ctx.actor, {
            workspaceId: ctx.workspace.id,
            connectionId: detail.id,
          }),
        )
      : null;
  // A connection that loads resources by their options (an API) shows its tables and its form.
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
  // The default cache policy of the connection: it is read here, with the screen, and not on
  // opening it.
  const cachePolicy = cacheSettingsDto.parse(
    await getConnectionCacheSettings(getCacheSettingsDeps(), ctx.actor, {
      workspaceId: ctx.workspace.id,
      connectionId: id,
    }),
  );

  const lastTest = detail.lastTest;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        back={{ href: workspaceHref(ctx.workspace.slug, "/data"), label: t("back") }}
        icon={<ConnectorIcon svg={manifest?.icon} />}
        title={detail.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {definition?.name ?? detail.connectorId}
            {lastTest ? (
              <>
                <StatusChip tone={lastTest.ok ? "success" : "danger"}>
                  {lastTest.ok ? t("testOk") : t("testFailed")}
                </StatusChip>
                <span className="text-caption">
                  {format.dateTime(lastTest.at, "medium", "short")}
                </span>
              </>
            ) : (
              <StatusChip tone="neutral">{t("neverTested")}</StatusChip>
            )}
          </span>
        }
      />

      <div
        className={`grid items-start gap-4 ${definition ? "xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : ""}`}
      >
        <div className="flex min-w-0 flex-col gap-4">
          {definition ? (
            <>
              {uploadForm && overview ? (
                <FormPanel title={tFiles("title")} titleId="files-title">
                  <FilesPanel
                    slug={ctx.workspace.slug}
                    connectionId={detail.id}
                    canQuery={ctx.allowed("query.edit")}
                    extensions={uploadForm.extensions}
                    fields={uploadForm.fields}
                    initial={overview}
                  />
                </FormPanel>
              ) : null}
              {resourceForm && resources ? (
                <FormPanel title={tResources("title")} titleId="resources-title">
                  <ResourcesPanel
                    slug={ctx.workspace.slug}
                    connectionId={detail.id}
                    canQuery={ctx.allowed("query.edit")}
                    fields={resourceForm.fields}
                    initial={resources}
                  />
                </FormPanel>
              ) : null}
              <FormPanel title={t("form.title")}>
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
              </FormPanel>
              {/* What was saved and cannot be read cannot be tested either: it is fixed first. */}
              {detail.problem === null ? (
                <>
                  <FormPanel title={t("test.title")}>
                    <TestSaved slug={ctx.workspace.slug} connectionId={detail.id} />
                  </FormPanel>
                  {manifest?.capabilities.includes("catalog") ? (
                    <FormPanel title={t("catalog.title")} titleId="catalog-title">
                      <CatalogExplorer slug={ctx.workspace.slug} connectionId={detail.id} />
                    </FormPanel>
                  ) : null}
                </>
              ) : null}
              <FormPanel title={t("limits.title")}>
                <QueryLimitsForm
                  slug={ctx.workspace.slug}
                  connectionId={detail.id}
                  initial={detail.queryLimits}
                />
              </FormPanel>
            </>
          ) : (
            <p role="status" className="text-body text-warning">
              {t("problems.unknown_connector")}
            </p>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {definition ? (
            <>
              <FormPanel title={t("cache.title")}>
                <ConnectionCachePolicyForm
                  slug={ctx.workspace.slug}
                  connectionId={detail.id}
                  initial={cachePolicy}
                />
                <div className="border-t pt-4">
                  <InvalidateCacheByUrl
                    scope="connection"
                    url={`/api/w/${encodeURIComponent(ctx.workspace.slug)}/connections/${encodeURIComponent(detail.id)}/cache/invalidate`}
                  />
                </div>
              </FormPanel>
              <FormPanel title={t("agentOutput.title")}>
                <AgentOutputForm
                  slug={ctx.workspace.slug}
                  connectionId={detail.id}
                  initial={{ level: detail.agentOutput, ...detail.agentSummary }}
                  installation={getConfig().AGENT_DATA_OUTPUT_DEFAULT}
                />
              </FormPanel>
            </>
          ) : null}
          <FormPanel title={t("delete.title")} intro={t("delete.intro")}>
            <div>
              <DeleteConnection
                slug={ctx.workspace.slug}
                connectionId={detail.id}
                name={detail.name}
              />
            </div>
          </FormPanel>
        </div>
      </div>
    </div>
  );
}
