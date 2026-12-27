import { CONNECTION_NAME_MAX_LENGTH } from "@mixto/db";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { ConnectionForm } from "@/components/connections/connection-form";
import { ConnectorIcon } from "@/components/connections/connector-icon";
import { Forbidden } from "@/components/forbidden";
import { StatePanel } from "@/components/state-panel";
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
  // Con un solo conector no hay nada que elegir.
  const chosen =
    definitions.find((d) => d.connectorId === asked) ??
    (asked === undefined && definitions.length === 1 ? definitions[0] : undefined);

  const back = (
    <Link href={base} className="text-body text-muted-foreground hover:text-foreground">
      {t("back")}
    </Link>
  );

  if (definitions.length === 0) {
    return (
      <StatePanel role="status" title={t("newTitle")} body={t("noConnectors")} action={back} />
    );
  }

  if (!chosen) {
    return (
      <div className="flex flex-col gap-6">
        {back}
        <header>
          <h1 className="text-title font-strong">{t("chooseConnector")}</h1>
          <p className="text-body text-muted-foreground">
            {asked === undefined ? t("chooseIntro") : t("unknownConnector")}
          </p>
        </header>
        <ul className="grid gap-3 sm:grid-cols-2">
          {definitions.map((d) => {
            const manifest = registry.get(d.connectorId)?.manifest;
            return (
              <li key={d.connectorId}>
                <Link
                  href={`${base}/new?connector=${encodeURIComponent(d.connectorId)}`}
                  className="flex h-full items-start gap-3 rounded-theme border bg-surface p-4 text-surface-foreground hover:bg-accent hover:text-accent-foreground"
                >
                  <ConnectorIcon svg={manifest?.icon} />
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
    <div className="flex max-w-2xl flex-col gap-6">
      {back}
      <header className="flex items-center gap-3">
        <ConnectorIcon svg={chosen.icon} />
        <div>
          <h1 className="text-title font-strong">{t("newTitle")}</h1>
          <p className="text-body text-muted-foreground">{chosen.name}</p>
        </div>
      </header>
      <ConnectionForm
        slug={ctx.workspace.slug}
        definition={chosen}
        nameMaxLength={CONNECTION_NAME_MAX_LENGTH}
      />
    </div>
  );
}
