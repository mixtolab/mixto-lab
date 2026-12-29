import { tintOf } from "@mixto/widgets-kit/tint";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ConnectorIcon } from "@/components/connections/connector-icon";
import { Panel } from "@/components/panel";
import { datasetPageHref } from "@/lib/dataset-client";
import type { AppFormat } from "@/lib/format";
import { workspaceHref } from "@/lib/nav";
import type { HomeDataset } from "@/server/home";

const DOTS = { ok: "bg-success", failed: "bg-danger", late: "bg-warning" } as const;
const HEAD = "px-2 pb-2 text-left text-caption font-emphasis text-muted-foreground";

/** The datasets and how up to date their data are (ADR 0306). */
export async function DataPanel({
  slug,
  datasets,
  drawingOf,
  format,
  now,
}: {
  slug: string;
  datasets: readonly HomeDataset[];
  drawingOf: (
    connectorId: string,
  ) => { icon?: string | undefined; family: "sql" | "tabular" | "api" } | undefined;
  format: AppFormat;
  now: Date;
}) {
  const t = await getTranslations("home.data");
  // Only a saved copy says how many rows it has: without any, the column would be empty.
  const withRows = datasets.some((one) => one.rows !== null);
  return (
    <Panel
      title={t("title")}
      actions={
        <Link
          href={workspaceHref(slug, "/datasets")}
          className="rounded-theme px-2 py-1 text-caption font-emphasis text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        >
          {t("see")}
        </Link>
      }
    >
      {datasets.length === 0 ? (
        <p className="border-t px-4 py-6 text-body text-muted-foreground">{t("empty")}</p>
      ) : (
        <div className="@container">
          <table aria-label={t("title")} className="w-full table-fixed text-body">
            <thead>
              <tr>
                <th scope="col" className={`${HEAD} pl-4`}>
                  {t("dataset")}
                </th>
                <th scope="col" className={`${HEAD} hidden @xl:table-cell`}>
                  {t("connection")}
                </th>
                {withRows ? (
                  <th scope="col" className={`${HEAD} hidden w-28 text-right @lg:table-cell`}>
                    {t("rows")}
                  </th>
                ) : null}
                <th scope="col" className={`${HEAD} w-44 pr-4 text-right`}>
                  {t("read")}
                </th>
              </tr>
            </thead>
            <tbody>
              {datasets.map((one) => {
                const drawing = one.connection ? drawingOf(one.connection.connectorId) : undefined;
                return (
                  <tr key={one.id} className="enter-row relative h-10 border-t hover:bg-accent">
                    <td className="py-1.5 pr-2 pl-4">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <ConnectorIcon
                          svg={drawing?.icon}
                          family={drawing?.family}
                          tint={tintOf(one.connection?.connectorId ?? one.id)}
                        />
                        <Link
                          href={datasetPageHref(slug, one.id)}
                          title={one.name}
                          className="min-w-0 truncate font-emphasis after:absolute after:inset-0"
                        >
                          {one.name}
                        </Link>
                      </span>
                    </td>
                    <td className="hidden truncate px-2 text-muted-foreground @xl:table-cell">
                      {one.connection?.name ?? t("savedSources")}
                    </td>
                    {withRows ? (
                      <td className="numeric hidden px-2 text-right @lg:table-cell">
                        {one.rows === null ? "—" : format.number(one.rows)}
                      </td>
                    ) : null}
                    <td className="px-2 pr-4 text-right">
                      <span className="inline-flex max-w-full items-center gap-2">
                        <span
                          className={`truncate ${one.state === "failed" ? "text-danger" : "text-muted-foreground"}`}
                        >
                          {one.state === "failed"
                            ? t("failed")
                            : one.readAt === null
                              ? t("never")
                              : format.relative(one.readAt, now)}
                        </span>
                        <span
                          aria-hidden
                          className={`size-1.5 shrink-0 rounded-pill ${one.readAt === null && one.state === "ok" ? "bg-border-strong" : DOTS[one.state]}`}
                        />
                        {one.state === "late" ? <span className="sr-only">{t("late")}</span> : null}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
