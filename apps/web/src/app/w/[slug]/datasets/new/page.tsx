import { getTranslations } from "next-intl/server";
import { NewDatasetForm } from "@/components/datasets/new-dataset-form";
import { Forbidden } from "@/components/forbidden";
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
    <div className="flex max-w-xl flex-col gap-6">
      <h1 className="text-title font-strong">{t("title")}</h1>
      <NewDatasetForm slug={slug} connections={connections} />
    </div>
  );
}
