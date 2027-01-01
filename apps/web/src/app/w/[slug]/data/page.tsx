import { getLocale } from "next-intl/server";
import { DeletingConnections } from "@/components/connections/deleting-connections";
import { DataPlace } from "@/components/data/data-place";
import { SourceList } from "@/components/data/source-list";
import { Forbidden } from "@/components/forbidden";
import { dataLocale } from "@/lib/format";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { listDeletingConnections } from "@/server/connections";
import { getConnectionDeps } from "@/server/connectors";
import { getDataModelDeps } from "@/server/data-model-api";
import { dataPlace } from "@/server/data-place";
import { dataRequestDtoOf, getDataRequestDeps } from "@/server/data-request-api";
import { listDataRequests } from "@/server/data-requests";
import { getDatasetDeps } from "@/server/dataset-api";

/** The one place for data: where it comes from, its tables and its models (ADR 0389). */
export default async function DataPage({ params }: { params: Promise<{ slug: string }> }) {
  const [{ slug }, locale] = await Promise.all([params, getLocale()]);
  const ctx = await getWorkspaceContext(slug);
  const canUse = ctx.allowed("query.use");
  const canConnect = ctx.allowed("connection.manage");
  if (!canUse && !canConnect) return <Forbidden ctx={ctx} permission="query.use" />;
  const { actor, workspace } = ctx;
  const now = new Date();
  const connections = getConnectionDeps();
  const [place, requests, leaving, format] = await Promise.all([
    dataPlace(
      { datasets: getDatasetDeps(), models: getDataModelDeps(), connections },
      actor,
      workspace.id,
      locale,
      now,
    ),
    canUse ? listDataRequests(getDataRequestDeps(), actor, workspace.id) : [],
    canConnect ? listDeletingConnections(connections, actor, workspace.id) : [],
    getAppFormat(workspace),
  ]);
  const deleting = (
    <DeletingConnections
      slug={slug}
      connections={leaving.map(({ id, name, failure, deletingAt }) => ({
        id,
        name,
        failure,
        since: format.dateTime(deletingAt, "medium", "short"),
      }))}
    />
  );
  if (!canUse) {
    return (
      <SourceList slug={slug} sources={place.sources} now={now.toISOString()}>
        {deleting}
      </SourceList>
    );
  }

  return (
    <DataPlace
      slug={slug}
      place={place}
      canEdit={ctx.allowed("query.edit")}
      canConnect={canConnect}
      requests={requests.map((one) => dataRequestDtoOf(one))}
      environment={{
        locale: dataLocale(workspace),
        timeZone: workspace.timezone,
        currency: workspace.currency,
        weekStart: workspace.weekStart,
      }}
      fallbackLocale={workspace.locale}
      now={now.toISOString()}
    >
      {deleting}
    </DataPlace>
  );
}
