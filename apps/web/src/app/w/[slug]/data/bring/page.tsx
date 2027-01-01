import { isUuid } from "@mixto/core";
import { getLocale } from "next-intl/server";
import { BringPlace } from "@/components/bring/bring-place";
import { Forbidden } from "@/components/forbidden";
import { bringStart } from "@/lib/bring/client";
import { dataLocale } from "@/lib/format";
import { getWorkspaceContext } from "@/server/access";
import { getBringFiles } from "@/server/bring-deps";

/** Bringing a table and joining it, from the place for data (ADR 0391). */
export default async function BringPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ slug }, query, locale] = await Promise.all([params, searchParams, getLocale()]);
  const ctx = await getWorkspaceContext(slug);
  if (!ctx.allowed("query.edit")) return <Forbidden ctx={ctx} permission="query.edit" />;
  const canConnect = ctx.allowed("connection.manage");
  const { workspace } = ctx;
  return (
    <BringPlace
      slug={workspace.slug}
      files={canConnect ? getBringFiles(locale) : null}
      canConnect={canConnect}
      environment={{
        locale: dataLocale(workspace),
        timeZone: workspace.timezone,
        currency: workspace.currency,
        weekStart: workspace.weekStart,
      }}
      start={bringStart(query)}
      modelId={typeof query.model === "string" && isUuid(query.model) ? query.model : null}
    />
  );
}
