import { getTranslations } from "next-intl/server";
import { NewDatasetForm } from "@/components/datasets/new-dataset-form";
import { Forbidden } from "@/components/forbidden";
import { PageHeader } from "@/components/page-header";
import { workspaceHref } from "@/lib/nav";
import { getWorkspaceContext } from "@/server/access";
import { connectionChoices, getDatasetDeps } from "@/server/dataset-api";

export default async function NewDatasetPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("datasets.new")]);
  if (!ctx.allowed("query.edit")) return <Forbidden ctx={ctx} permission="query.edit" />;
  const connections = await connectionChoices(getDatasetDeps(), {
    actor: ctx.actor,
    workspaceId: ctx.workspace.id,
  });
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        back={{ href: workspaceHref(ctx.workspace.slug, "/datasets"), label: t("back") }}
        title={t("title")}
        subtitle={t("intro")}
      />
      <div className="w-full max-w-xl">
        <NewDatasetForm slug={slug} connections={connections} />
      </div>
    </div>
  );
}
