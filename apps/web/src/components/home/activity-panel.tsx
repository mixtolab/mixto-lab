import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Panel } from "@/components/panel";
import type { AppFormat } from "@/lib/format";
import type { HomeActivity } from "@/server/home";
import { Person } from "./people";

const KEYS = {
  "page.created": "pageCreated",
  "page.version_saved": "pageSaved",
  "page.published": "pagePublished",
  "dataset.created": "datasetCreated",
  "dataset.published": "datasetPublished",
  "connection.created": "connectionCreated",
} as const satisfies Readonly<Record<HomeActivity["action"], string>>;

/** The last things done in the workspace, told with names (ADR 0306). */
export async function ActivityPanel({
  items,
  hrefOf,
  auditHref,
  format,
  now,
}: {
  items: readonly HomeActivity[];
  hrefOf: (item: HomeActivity) => string;
  /** The whole log, for whoever may see it. */
  auditHref: string | null;
  format: AppFormat;
  now: Date;
}) {
  const t = await getTranslations("home.activity");
  return (
    <Panel
      title={t("title")}
      actions={
        auditHref === null ? null : (
          <Link
            href={auditHref}
            className="rounded-theme px-2 py-1 text-caption font-emphasis text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            {t("see")}
          </Link>
        )
      }
    >
      <ul className="flex flex-col px-4 pb-3">
        {items.map((item) => {
          const person = item.person?.name ?? t("someone");
          const key = KEYS[item.action];
          return (
            <li
              key={item.id}
              className="enter-row relative flex items-start gap-2.5 py-1.5 text-body not-last:before:absolute not-last:before:top-8 not-last:before:-bottom-1 not-last:before:left-2.5 not-last:before:w-(--mx-border-thin) not-last:before:bg-border"
            >
              <Person name={person} />
              <p className="min-w-0 flex-1 text-muted-foreground">
                {t.rich(item.person?.self ? `self.${key}` : `other.${key}`, {
                  person,
                  target: item.target.name,
                  who: (chunks) => (
                    <span className="font-emphasis text-card-foreground">{chunks}</span>
                  ),
                  what: (chunks) => (
                    <Link
                      href={hrefOf(item)}
                      className="break-words font-emphasis text-card-foreground hover:underline"
                    >
                      {chunks}
                    </Link>
                  ),
                })}
              </p>
              <time
                dateTime={item.at.toISOString()}
                className="shrink-0 text-caption text-muted-foreground"
              >
                {format.relative(item.at, now)}
              </time>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
