import { Database } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { ListToolbar } from "@/components/list-toolbar";
import { PageHeader } from "@/components/page-header";
import { buttonPrimary } from "@/components/state-panel";
import { StatusChip } from "@/components/status-chip";
import { listQuery } from "@/lib/dataset-api";
import { datasetPageHref } from "@/lib/dataset-client";
import { workspaceHref } from "@/lib/nav";
import { getAppFormat } from "@/lib/server-format";
import { getWorkspaceContext } from "@/server/access";
import { datasetList, getDatasetDeps } from "@/server/dataset-api";
import { listDatasetFolders } from "@/server/datasets";

/** The datasets of the workspace, with search by text and by folder. */
export default async function DatasetsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ slug }, raw] = await Promise.all([params, searchParams]);
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("datasets.list")]);
  if (!ctx.allowed("query.edit")) return <Forbidden ctx={ctx} permission="query.edit" />;
  const format = await getAppFormat(ctx.workspace);

  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const parsed = listQuery.safeParse({
    ...(first(raw.search) ? { search: first(raw.search) } : {}),
    ...(first(raw.folder) ? { folder: first(raw.folder) } : {}),
  });
  const filter = parsed.success ? parsed.data : {};
  const api = { actor: ctx.actor, workspaceId: ctx.workspace.id };
  const deps = getDatasetDeps();
  const [datasets, folders] = await Promise.all([
    datasetList(deps, api, filter),
    listDatasetFolders(deps, ctx.actor, ctx.workspace.id),
  ]);
  const filtered = filter.search !== undefined || filter.folder !== undefined;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("title")}
        subtitle={t("intro")}
        actions={
          <Link href={workspaceHref(slug, "/datasets/new")} className={buttonPrimary}>
            {t("new")}
          </Link>
        }
      />

      <ListToolbar
        search={{
          name: "search",
          label: t("searchLabel"),
          placeholder: t("searchPlaceholder"),
          value: filter.search ?? "",
          maxLength: 200,
        }}
        selects={[
          {
            name: "folder",
            label: t("folderLabel"),
            value: filter.folder ?? "",
            options: [
              { value: "", label: t("allFolders") },
              ...folders.map((f) => ({ value: f.folder, label: `${f.folder} (${f.count})` })),
            ],
          },
        ]}
      />

      {datasets.length === 0 ? (
        <div
          role="status"
          className="flex flex-col gap-1 rounded-theme-large border bg-card px-4 py-10 text-center"
        >
          <p className="font-emphasis">{filtered ? t("noResults") : t("empty")}</p>
          {filtered ? null : <p className="text-muted-foreground">{t("emptyBody")}</p>}
        </div>
      ) : (
        <div data-enter="panel" className="overflow-x-auto rounded-theme-large border bg-card">
          <table aria-label={t("table")} className="w-full min-w-max text-body">
            <thead className="text-left text-muted-foreground">
              <tr className="h-10">
                {(["name", "connection", "folder", "version", "updated"] as const).map((column) => (
                  <th key={column} scope="col" className="px-4 text-caption font-emphasis">
                    {t(column)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {datasets.map((d) => (
                <tr key={d.id} data-enter="row" className="border-t motion-colors hover:bg-muted">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-3">
                      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-theme bg-primary/15 text-primary">
                        <Database aria-hidden className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <Link
                          href={datasetPageHref(slug, d.id)}
                          className="font-emphasis hover:underline"
                        >
                          {d.name}
                        </Link>
                        {d.description ? (
                          <p className="text-caption text-muted-foreground">{d.description}</p>
                        ) : null}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">
                    {d.connectionName ?? t("savedSources")}
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">{d.folder ?? t("noFolder")}</td>
                  <td className="px-4 py-2.5">
                    <span className="flex gap-1.5">
                      <StatusChip tone={d.published ? "success" : "neutral"}>
                        {d.published
                          ? t("publishedNumber", { number: d.published.number })
                          : t("unpublished")}
                      </StatusChip>
                      {d.hasDraft ? <StatusChip tone="warning">{t("hasDraft")}</StatusChip> : null}
                    </span>
                  </td>
                  <td className="numeric px-4 py-2.5 text-muted-foreground">
                    {format.dateTime(new Date(d.updatedAt), "medium", "short")}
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
