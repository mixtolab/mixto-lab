import { getTranslations } from "next-intl/server";
import { NewDatasetForm } from "@/components/datasets/new-dataset-form";
import { Forbidden } from "@/components/forbidden";
import { PageHeader } from "@/components/page-header";
import { bringHref } from "@/lib/bring/client";
import { getWorkspaceContext } from "@/server/access";
import { connectionChoices, getDatasetDeps } from "@/server/dataset-api";

/** Writing a query by hand; a table is brought as it is in its own screen (ADR 0391). */
export default async function NewDatasetPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("datasets.new")]);
  if (!ctx.allowed("query.edit")) return <Forbidden ctx={ctx} permission="query.edit" />;
  const connections = await connectionChoices(getDatasetDeps(), {
    actor: ctx.actor,
    workspaceId: ctx.workspace.id,
  });
  const { connection } = await searchParams;
  const chosen = connections.find((one) => one.id === connection);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        back={{ href: bringHref(ctx.workspace.slug), label: t("back") }}
        title={t("title")}
        subtitle={t("intro")}
      />
      <div className="w-full max-w-xl">
        <NewDatasetForm
          slug={slug}
          connections={connections}
          canConnect={ctx.allowed("connection.manage")}
          from={chosen?.id}
        />
      </div>
    </div>
  );
}
