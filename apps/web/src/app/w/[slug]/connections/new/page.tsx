import { CONNECTION_NAME_MAX_LENGTH } from "@mixto/db";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { ConnectionForm } from "@/components/connections/connection-form";
import { ConnectorIcon } from "@/components/connections/connector-icon";
import { Forbidden } from "@/components/forbidden";
import { FormPanel } from "@/components/form-panel";
import { PageHeader } from "@/components/page-header";
import { buttonSecondary, StatePanel } from "@/components/state-panel";
import { workspaceHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";
import { toFormDefinition } from "@/server/connector-form";
import { getConnectorRegistry } from "@/server/connectors";

export default async function NewConnectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ connector?: string | string[] }>;
}) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const [ctx, t, locale] = await Promise.all([
    getWorkspaceContext(slug),
    getTranslations("connections"),
    getLocale(),
  ]);
  if (!ctx.allowed("connection.manage"))
    return <Forbidden ctx={ctx} permission="connection.manage" />;
  const base = workspaceHref(ctx.workspace.slug, "/connections");
  const registry = getConnectorRegistry();
  const definitions = registry.list().map((manifest) => toFormDefinition(manifest, locale));
  const asked = Array.isArray(query.connector) ? query.connector[0] : query.connector;
  // With a single connector there is nothing to choose.
  const chosen =
    definitions.find((d) => d.connectorId === asked) ??
    (asked === undefined && definitions.length === 1 ? definitions[0] : undefined);

  const back = { href: workspaceHref(ctx.workspace.slug, "/data"), label: t("back") };

  if (definitions.length === 0) {
    return (
      <StatePanel
        role="status"
        title={t("newTitle")}
        body={t("noConnectors")}
        action={
          <Link href={back.href} className={buttonSecondary}>
            {back.label}
          </Link>
        }
      />
    );
  }

  if (!chosen) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          back={back}
          title={t("chooseConnector")}
          subtitle={asked === undefined ? t("chooseIntro") : t("unknownConnector")}
        />
        <ul className="grid gap-3 sm:grid-cols-2">
          {definitions.map((d) => {
            const manifest = registry.get(d.connectorId)?.manifest;
            return (
              <li key={d.connectorId}>
                <Link
                  href={`${base}/new?connector=${encodeURIComponent(d.connectorId)}`}
                  className="flex h-full items-start gap-3 rounded-theme-large border bg-card p-4 text-card-foreground motion-lift hover:bg-accent hover:text-accent-foreground"
                >
                  <ConnectorIcon svg={manifest?.icon} family={manifest?.family} />
                  <span className="min-w-0">
                    <span className="block font-emphasis">{d.name}</span>
                    {d.description ? (
                      <span className="block text-body text-muted-foreground">{d.description}</span>
                    ) : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        back={back}
        icon={<ConnectorIcon svg={chosen.icon} />}
        title={t("newTitle")}
        subtitle={chosen.name}
      />
      <div className="w-full max-w-2xl">
        <FormPanel title={t("form.title")}>
          <ConnectionForm
            slug={ctx.workspace.slug}
            definition={chosen}
            nameMaxLength={CONNECTION_NAME_MAX_LENGTH}
          />
        </FormPanel>
      </div>
    </div>
  );
}
