"use client";

/** A table in the one place for data (ADR 0389): what it is, what it brings and how it stands. */
import { Table2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Fragment, type ReactNode } from "react";
import { sourceIcon } from "@/components/workbench/data-tree";
import type { PlaceRow } from "@/lib/data-place/blocks";
import { datasetPageHref } from "@/lib/dataset-client";
import { foundAt } from "@/lib/plain-text";

/** What was searched, marked where it is. */
export function Marked({ text, wanted }: { text: string; wanted: string }) {
  const at = foundAt(text, wanted);
  if (at === null) return text;
  const [from, to] = at;
  return (
    <>
      {text.slice(0, from)}
      <mark className="rounded-theme-small bg-primary/20 text-inherit">{text.slice(from, to)}</mark>
      {text.slice(to)}
    </>
  );
}

/** Where each step of the tree goes. Deeper than these, the last one is as far as it moves. */
const INDENT = ["pl-4", "pl-10", "pl-16", "pl-22"] as const;
const LINE = ["left-6", "left-12", "left-18"] as const;
const last = <T,>(all: readonly T[], at: number): T | undefined =>
  all[Math.min(at, all.length - 1)];

/** The lines that say which table each one hangs from. */
function Lines({ lines }: { lines: readonly boolean[] }) {
  return lines.map((goesOn, at) => {
    const own = at === lines.length - 1;
    const place = last(LINE, at);
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: the steps are only told apart by their place
      <Fragment key={at}>
        {goesOn ? <span aria-hidden className={`absolute inset-y-0 border-l ${place}`} /> : null}
        {own ? (
          <span
            aria-hidden
            className={`absolute top-0 h-1/2 w-3 rounded-bl-theme border-b border-l ${place}`}
          />
        ) : null}
      </Fragment>
    );
  });
}

/** The columns that are drawn: the line cuts them long before. */
const COLUMNS = 24;

export function DataRow({
  slug,
  row,
  wanted,
  keyed,
  rows,
  age,
}: {
  slug: string;
  row: PlaceRow;
  wanted: string;
  /** Some table beside it says what one of its rows is. */
  keyed: boolean;
  /** How many it has, already written; `null` while it is not known. */
  rows: string | null;
  age: ReactNode;
}) {
  const t = useTranslations("data");
  const { table } = row;
  const Icon = table === null ? Table2 : sourceIcon(table.source);
  const href = table === null ? null : datasetPageHref(slug, table.id);
  const found = row.columns.filter((one) => one.found);
  const [lost, ...others] = row.lost;
  /** Where there is no room for both, it goes instead of how many rows it has. */
  const besides = found.length > 0 || row.by !== null || lost !== undefined || table === null;
  /** So does since when it is not read, when nothing else has to be said. */
  const behind = !besides && table !== null && table.state !== "ok";
  return (
    <li
      data-enter="row"
      className={`relative grid h-11 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-t pr-4 text-body motion-colors hover:bg-muted @3xl:h-9 ${keyed ? "@3xl:grid-cols-[minmax(0,15rem)_minmax(0,8.5rem)_minmax(0,1fr)_6.5rem_6.5rem]" : "@3xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)_6.5rem_6.5rem]"}`}
    >
      <Lines lines={row.lines} />
      <span className={`flex min-w-0 items-center gap-2 ${last(INDENT, row.lines.length)}`}>
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {href === null ? (
          <span className="truncate text-danger">{row.title}</span>
        ) : (
          // The whole line opens the table; its columns are over it.
          <Link
            href={href}
            title={row.title}
            className="truncate font-emphasis after:absolute after:inset-0"
          >
            <Marked text={row.title} wanted={wanted} />
          </Link>
        )}
        {row.under === null ? null : (
          <span className="sr-only">{t("under", { name: row.under })}</span>
        )}
        {row.also.length === 0 ? null : (
          <span className="truncate text-caption text-muted-foreground">
            {t("also", { names: row.also.join(", ") })}
          </span>
        )}
        {row.alone ? (
          <span className="shrink-0 rounded-pill border border-dashed px-2 text-caption text-muted-foreground">
            {t("alone")}
          </span>
        ) : null}
        {table?.published === false ? (
          <span className="shrink-0 rounded-pill bg-muted px-2 text-caption text-muted-foreground">
            {t("unpublished")}
          </span>
        ) : null}
      </span>
      {keyed ? (
        <span className="truncate text-caption text-muted-foreground @max-3xl:hidden">
          {row.rowOf.length === 0 ? null : t("rowOf", { names: row.rowOf.join(", ") })}
        </span>
      ) : null}
      <span
        className={`flex min-w-0 items-center gap-3.5 overflow-hidden text-caption @3xl:[mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)] ${besides ? "@max-3xl:max-w-[40vw]" : "@max-3xl:hidden"}`}
      >
        {row.by === null ? null : (
          <span className="shrink-0 rounded-theme-small bg-primary/20 px-1">
            {t(row.by === "query" ? "inQuery" : "inDescription")}
          </span>
        )}
        {table === null ? <span className="shrink-0 text-danger">{t("gone")}</span> : null}
        {lost === undefined ? null : (
          <span
            className={`text-danger @max-3xl:truncate @3xl:shrink-0 ${found.length > 0 ? "@max-3xl:hidden" : ""}`}
          >
            {t("lost", { name: lost, more: others.length })}
          </span>
        )}
        {table?.published && table.columns === null ? (
          <span className="truncate text-muted-foreground">{t("columnsUnknown")}</span>
        ) : null}
        {href === null
          ? null
          : row.columns.slice(0, COLUMNS).map((column) => (
              <Link
                key={column.name}
                href={`${href}?column=${encodeURIComponent(column.name)}`}
                // With the keyboard, what was found; the others are inside of the table.
                tabIndex={column.found ? undefined : -1}
                className={`relative hover:underline @max-3xl:truncate @3xl:shrink-0 ${column.found ? "" : "text-muted-foreground"} ${column === found[0] ? "" : "@max-3xl:hidden"}`}
              >
                <Marked text={column.label} wanted={wanted} />
              </Link>
            ))}
      </span>
      <span
        className={`numeric text-right text-caption ${besides || behind ? "@max-3xl:hidden" : ""}`}
      >
        {rows}
      </span>
      <span
        className={`truncate text-right text-caption text-muted-foreground ${behind ? "" : "@max-3xl:hidden"}`}
      >
        {age}
      </span>
    </li>
  );
}
