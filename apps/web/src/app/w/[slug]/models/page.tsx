import { Boxes } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { NewModel } from "@/components/models/new-model";
import { PageHeader } from "@/components/page-header";
import { StatusChip } from "@/components/status-chip";
import { workspaceHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { getDataModelDeps } from "@/server/data-model-api";
import { listDataModels } from "@/server/data-models";

/** The data models of the workspace. */
export default async function ModelsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("models.list")]);
  if (!ctx.allowed("query.edit")) return <Forbidden ctx={ctx} permission="query.edit" />;
  const [format, models] = await Promise.all([
    getAppFormat(ctx.workspace),
    listDataModels(getDataModelDeps(), ctx.actor, ctx.workspace.id),
  ]);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("title")} subtitle={t("intro")} actions={<NewModel slug={slug} />} />
      {models.length === 0 ? (
        <div
          role="status"
          className="flex flex-col gap-1 rounded-theme-large border bg-card px-4 py-10 text-center"
        >
          <p className="font-emphasis">{t("empty")}</p>
          <p className="text-muted-foreground">{t("emptyBody")}</p>
        </div>
      ) : (
        <div data-enter="panel" className="overflow-x-auto rounded-theme-large border bg-card">
          <table aria-label={t("table")} className="w-full min-w-max text-body">
            <thead className="text-left text-muted-foreground">
              <tr className="h-10">
                {(["name", "version", "updated"] as const).map((column) => (
                  <th key={column} scope="col" className="px-4 text-caption font-emphasis">
                    {t(column)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {models.map((model) => (
                <tr
                  key={model.id}
                  data-enter="row"
                  className="border-t motion-colors hover:bg-muted"
                >
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-3">
                      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-theme bg-primary/15 text-primary">
                        <Boxes aria-hidden className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <Link
                          href={workspaceHref(slug, `/models/${model.id}`)}
                          className="font-emphasis hover:underline"
                        >
                          {model.name}
                        </Link>
                        {model.description ? (
                          <p className="text-caption text-muted-foreground">{model.description}</p>
                        ) : null}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusChip tone={model.published ? "success" : "neutral"}>
                      {model.published
                        ? t("publishedNumber", { number: model.published.number })
                        : t("unpublished")}
                    </StatusChip>
                  </td>
                  <td className="numeric px-4 py-2.5 text-muted-foreground">
                    {format.dateTime(new Date(model.updatedAt), "medium", "short")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
