import { Icon } from "@mixto/ui";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Forbidden } from "@/components/forbidden";
import { ListToolbar } from "@/components/list-toolbar";
import { PageHeader } from "@/components/page-header";
import { PageTile } from "@/components/page-tile";
import { DeletedPages } from "@/components/pages/deleted-pages";
import { PageActions } from "@/components/pages/page-actions";
import { buttonPrimary } from "@/components/state-panel";
import { StatusChip } from "@/components/status-chip";
import { workspaceHref } from "@/lib/nav";
import { pageHref } from "@/lib/page-href";
import { getWorkspaceContext } from "@/server/access";
import { getPageDeps } from "@/server/page-api";
import { favoritePageIds } from "@/server/page-favorites";
import { listDeletedPages, listPages, type PageSummary } from "@/server/pages";

type Status = "draft" | "published" | "changes";

const statusOf = (page: PageSummary): Status => {
  if (page.published === null) return "draft";
  // `latestNumber` only reaches whoever edits: for the others, a published one is published.
  return page.latestNumber !== null && page.latestNumber > page.published.number
    ? "changes"
    : "published";
};

const TONES = { draft: "neutral", published: "success", changes: "warning" } as const;

const first = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value)?.slice(0, 200) ?? "";

/** The pages of the workspace, with search by name, folder and state (F2 task 21). */
export default async function PagesList({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ slug }, raw] = await Promise.all([params, searchParams]);
  const [ctx, t] = await Promise.all([getWorkspaceContext(slug), getTranslations("pages.list")]);
  if (!ctx.allowed("page.view")) return <Forbidden ctx={ctx} permission="page.view" />;
  const editor = ctx.allowed("page.edit");
  const [pages, deleted, favorites] = await Promise.all([
    listPages(getPageDeps(), ctx.actor, ctx.workspace.id),
    editor ? listDeletedPages(getPageDeps(), ctx.actor, ctx.workspace.id) : [],
    favoritePageIds(getPageDeps().db, ctx.actor, ctx.workspace.id),
  ]);

  const search = first(raw.search).trim();
  const folder = first(raw.folder);
  const status = editor ? first(raw.status) : "";
  const fold = (text: string) => text.toLocaleLowerCase(ctx.workspace.locale);
  const folders = [...new Set(pages.flatMap((p) => (p.folder === null ? [] : [p.folder])))];
  const shown = pages.filter(
    (p) =>
      (search === "" || fold(p.name).includes(fold(search))) &&
      (folder === "" || p.folder === folder || p.folder?.startsWith(`${folder}/`) === true) &&
      (status === "" || statusOf(p) === status),
  );
  // Favorites first, so a phone finds them without a sidebar (ADR 0299).
  shown.sort((a, b) => Number(favorites.has(b.id)) - Number(favorites.has(a.id)));

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("title")}
        subtitle={t("intro")}
        actions={
          editor ? (
            <Link href={workspaceHref(slug, "/pages/new")} className={buttonPrimary}>
              {t("new")}
            </Link>
          ) : null
        }
      />

      {pages.length === 0 ? null : (
        <ListToolbar
          search={{
            name: "search",
            label: t("searchLabel"),
            value: first(raw.search),
            maxLength: 200,
          }}
          selects={[
            ...(folders.length === 0
              ? []
              : [
                  {
                    name: "folder",
                    label: t("folderLabel"),
                    value: folder,
                    options: [
                      { value: "", label: t("allFolders") },
                      ...folders.map((name) => ({ value: name, label: name })),
                    ],
                  },
                ]),
            ...(editor
              ? [
                  {
                    name: "status",
                    label: t("statusLabel"),
                    value: status,
                    options: [
                      { value: "", label: t("allStatuses") },
                      ...(["draft", "published", "changes"] as const).map((value) => ({
                        value,
                        label: t(value),
                      })),
                    ],
                  },
                ]
              : []),
          ]}
        />
      )}

      {shown.length === 0 ? (
        <div
          role="status"
          className="flex flex-col gap-1 rounded-theme-large border bg-card px-4 py-10 text-center text-card-foreground"
        >
          <p className="font-emphasis">{pages.length === 0 ? t("empty") : t("noResults")}</p>
          {pages.length === 0 ? (
            <p className="text-muted-foreground">{t(editor ? "emptyEditor" : "emptyViewer")}</p>
          ) : null}
        </div>
      ) : (
        <div
          data-enter="panel"
          className="overflow-x-auto rounded-theme-large border bg-card text-card-foreground"
        >
          <table aria-label={t("table")} className="w-full text-body">
            <thead className="text-left text-muted-foreground">
              <tr className="h-10">
                <th scope="col" className="px-4 text-caption font-emphasis">
                  {t("name")}
                </th>
                <th scope="col" className="hidden px-4 text-caption font-emphasis md:table-cell">
                  {t("folder")}
                </th>
                {editor ? (
                  <>
                    <th scope="col" className="px-4 text-caption font-emphasis">
                      {t("status")}
                    </th>
                    <th scope="col" className="px-4 text-right text-caption font-emphasis">
                      {t("actions")}
                    </th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const state = statusOf(p);
                const edit = workspaceHref(slug, `/pages/${p.id}`);
                return (
                  <tr key={p.id} data-enter="row" className="border-t motion-colors hover:bg-muted">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        <PageTile slug={p.slug} large />
                        <Link
                          href={state === "draft" ? edit : pageHref(slug, p.slug)}
                          className="font-emphasis hover:underline"
                        >
                          {p.name}
                        </Link>
                        {favorites.has(p.id) ? (
                          <>
                            <Icon
                              name="star"
                              className="size-3.5 fill-current text-muted-foreground"
                            />
                            <span className="sr-only">{t("favorite")}</span>
                          </>
                        ) : null}
                      </div>
                    </td>
                    <td className="hidden px-4 py-2.5 text-muted-foreground md:table-cell">
                      {p.folder ?? t("noFolder")}
                    </td>
                    {editor ? (
                      <>
                        <td className="px-4 py-2.5">
                          <StatusChip tone={TONES[state]}>{t(state)}</StatusChip>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <Link
                              href={edit}
                              aria-label={t("editPage", { name: p.name })}
                              className="font-emphasis text-primary hover:underline"
                            >
                              {t("edit")}
                            </Link>
                            <PageActions
                              slug={slug}
                              page={{
                                id: p.id,
                                name: p.name,
                                folder: p.folder,
                                published: p.published !== null,
                              }}
                            />
                          </div>
                        </td>
                      </>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {deleted.length === 0 ? null : <DeletedPages slug={slug} pages={deleted} />}
    </div>
  );
}
