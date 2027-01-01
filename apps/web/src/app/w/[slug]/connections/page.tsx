import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { InvalidateCacheByUrl } from "@/components/cache/invalidate-cache";
import { ConnectorIcon } from "@/components/connections/connector-icon";
import { DeletingConnections } from "@/components/connections/deleting-connections";
import { Forbidden } from "@/components/forbidden";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { buttonPrimary } from "@/components/state-panel";
import { StatusChip } from "@/components/status-chip";
import { workspaceHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { listConnections, listDeletingConnections } from "@/server/connections";
import { toFormDefinition } from "@/server/connector-form";
import { getConnectionDeps, getConnectorRegistry } from "@/server/connectors";

export default async function ConnectionsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t, locale] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("connections"),
    getLocale(),
  ]);
  if (!ctx.allowed("connection.manage"))
    return <Forbidden ctx={ctx} permission="connection.manage" />;
  const format = await getAppFormat(ctx.workspace);
  const registry = getConnectorRegistry();
  const deps = getConnectionDeps();
  const [connections, deleting] = await Promise.all([
    listConnections(deps, ctx.actor, ctx.workspace.id),
    listDeletingConnections(deps, ctx.actor, ctx.workspace.id),
  ]);
  const base = workspaceHref(ctx.workspace.slug, "/connections");

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("title")}
        subtitle={t("intro")}
        actions={
          <Link href={`${base}/new`} className={buttonPrimary}>
            {t("new")}
          </Link>
        }
      />

      <DeletingConnections
        slug={ctx.workspace.slug}
        connections={deleting.map((c) => ({
          id: c.id,
          name: c.name,
          failure: c.failure,
          since: format.dateTime(c.deletingAt, "medium", "short"),
        }))}
      />

      {connections.length === 0 ? (
        <section className="flex flex-col gap-1 rounded-theme-large border bg-card p-6 text-card-foreground">
          <h2 className="font-emphasis">{t("empty")}</h2>
          <p className="text-body text-muted-foreground">{t("emptyBody")}</p>
        </section>
      ) : (
        <div
          data-enter="panel"
          className="overflow-hidden rounded-theme-large border bg-card text-card-foreground"
        >
          <div
            aria-hidden
            className="hidden h-10 grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.4fr)] items-center gap-3 px-4 text-caption font-emphasis text-muted-foreground sm:grid"
          >
            <span>{t("columns.name")}</span>
            <span>{t("columns.type")}</span>
            <span>{t("lastTest")}</span>
          </div>
          <ul className="divide-y border-t">
            {connections.map((c) => {
              const manifest = registry.get(c.connectorId)?.manifest;
              const connectorName = manifest
                ? toFormDefinition(manifest, locale).name
                : c.connectorId;
              return (
                <li key={c.id} data-enter="row">
                  <Link
                    href={`${base}/${encodeURIComponent(c.id)}`}
                    className="flex min-h-13 flex-wrap items-center gap-3 px-4 py-2 text-body hover:bg-muted sm:grid sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.4fr)]"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <ConnectorIcon svg={manifest?.icon} />
                      <span className="truncate font-emphasis">{c.name}</span>
                    </span>
                    <span className="truncate text-muted-foreground">
                      {connectorName}
                      {c.installed ? null : ` · ${t("notInstalled")}`}
                    </span>
                    <span className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                      {c.lastTest ? (
                        <>
                          <StatusChip tone={c.lastTest.ok ? "success" : "danger"}>
                            {c.lastTest.ok ? t("testOk") : t("testFailed")}
                          </StatusChip>
                          {format.dateTime(c.lastTest.at, "medium", "short")}
                        </>
                      ) : (
                        <StatusChip tone="neutral">{t("neverTested")}</StatusChip>
                      )}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {ctx.allowed("workspace.configure") ? (
        <Panel title={t("cache.title")}>
          <div className="border-t px-4 py-3.5">
            <InvalidateCacheByUrl
              scope="all"
              url={`/api/w/${encodeURIComponent(ctx.workspace.slug)}/cache/invalidate`}
            />
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
