"use client";

/** Where the data comes from: each source with the tables it has (ADR 0391). */
import { iconButtonClass, SearchField } from "@mixto/ui";
import { Check, ChevronRight, Plug, Table2, Upload, X } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { SourceHelpBlock } from "@/components/connections/source-help";
import type { CatalogFailure } from "@/components/connections/use-catalog-problem";
import { buttonSecondary } from "@/components/forms/classes";
import { sourceIcon } from "@/components/workbench/data-tree";
import type { BringSource, Joinable, SourceTable } from "@/lib/bring/api";
import { workspaceHref } from "@/lib/nav";
import { useAppFormat } from "@/lib/use-format";
import type { Bring } from "./use-bring";

/** With up to this many tables, a source is seen whole without opening it. */
const SHORT = 12;

const sameTable = (table: Joinable | null, source: string, path: readonly string[]): boolean =>
  table !== null &&
  "path" in table &&
  table.connectionId === source &&
  JSON.stringify(table.path) === JSON.stringify(path);

export function SourceTree({
  slug,
  bring,
  onUpload,
  canConnect,
  apart,
  onRead,
  onClose,
}: {
  slug: string;
  bring: Bring;
  /** `null`: whoever brings cannot upload files. */
  onUpload: (() => void) | null;
  canConnect: boolean;
  /** Connecting opens in another tab: what is being made here stays. */
  apart: boolean;
  /** Asks a source for what it has; why it could not, if it did not answer. */
  onRead: (source: BringSource) => Promise<CatalogFailure | null>;
  onClose: () => void;
}) {
  const t = useTranslations("bring");
  const { sources, searching, openSource } = bring;
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [reading, setReading] = useState<string | null>(null);
  const [failed, setFailed] = useState<ReadonlyMap<string, CatalogFailure>>(new Map());
  // With only one there is nothing to choose, a short one fits whole, and the one an address names
  // is the one looked for.
  const startsOpen = ({ id, total }: BringSource) =>
    id === openSource || sources?.length === 1 || (total > 0 && total <= SHORT);
  const isOpen = (one: BringSource) => searching || startsOpen(one) !== toggled.has(one.id);
  const shown = (sources ?? []).filter((one) => !searching || one.tables.length > 0);
  const away = apart ? { target: "_blank", rel: "noreferrer" } : {};
  return (
    <section
      aria-label={t("from")}
      className="flex h-full min-h-0 flex-col bg-background text-body text-foreground"
    >
      <div className="flex flex-col gap-2 px-2.5 pt-2.5 pb-2">
        <div className="flex h-control items-center gap-1 pl-2 md:h-8">
          <h2 className="min-w-0 flex-1 truncate font-strong">{t("from")}</h2>
          <button
            type="button"
            aria-label={t("close")}
            title={t("close")}
            className={`lg:hidden ${iconButtonClass("ghost", "small")}`}
            onClick={onClose}
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
        <SearchField
          label={t("search")}
          value={bring.text}
          className="max-w-none"
          onChange={(event) => bring.setText(event.target.value)}
        />
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-3 [scrollbar-width:thin]">
        {sources === null ? (
          <p role="status" className="px-2 py-2 text-muted-foreground">
            {bring.listFailure === null ? t("looking") : t("listFailed")}
          </p>
        ) : shown.length === 0 ? (
          <p className="px-2 py-2 text-muted-foreground">
            {searching ? t("nothingFound", { text: bring.text.trim() }) : t("noSources")}
          </p>
        ) : (
          shown.map((one) => (
            <Source
              key={one.id}
              slug={slug}
              source={one}
              open={isOpen(one)}
              fixed={searching}
              table={bring.table}
              away={away}
              reading={reading === one.id}
              failure={failed.get(one.id) ?? null}
              onToggle={() =>
                setToggled((before) => {
                  const next = new Set(before);
                  if (!next.delete(one.id)) next.add(one.id);
                  return next;
                })
              }
              onRead={
                canConnect
                  ? async () => {
                      setReading(one.id);
                      const failure = await onRead(one);
                      setReading(null);
                      setFailed((before) => {
                        const next = new Map(before);
                        next.delete(one.id);
                        return failure === null ? next : next.set(one.id, failure);
                      });
                    }
                  : null
              }
              onChoose={(path) => {
                bring.choose({ connectionId: one.id, path: [...path] });
                onClose();
              }}
            />
          ))
        )}
      </div>
      <div className="flex gap-2 border-t p-2 empty:hidden">
        {onUpload === null ? null : (
          <button type="button" className={`min-w-0 flex-1 ${buttonSecondary}`} onClick={onUpload}>
            <Upload aria-hidden className="size-4" />
            {t("upload")}
          </button>
        )}
        {canConnect ? (
          <Link
            href={workspaceHref(slug, "/connections/new")}
            {...away}
            className={`min-w-0 flex-1 ${buttonSecondary}`}
          >
            <Plug aria-hidden className="size-4" />
            {t("connect")}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

function Source({
  slug,
  source,
  open,
  fixed,
  table,
  away,
  reading,
  failure,
  onToggle,
  onRead,
  onChoose,
}: {
  slug: string;
  source: BringSource;
  open: boolean;
  /** While searching, what was found is all there is to see. */
  fixed: boolean;
  table: Joinable | null;
  away: { target?: string; rel?: string };
  reading: boolean;
  failure: CatalogFailure | null;
  onToggle: () => void;
  onRead: (() => void) | null;
  onChoose: (path: readonly string[]) => void;
}) {
  const t = useTranslations("bring");
  const spanish = useLocale().startsWith("es");
  const kind = spanish ? source.kind.es : source.kind.en;
  const Icon = sourceIcon({ name: source.name, connector: kind, family: source.family });
  // Two tables that are called the same are told apart by where they are.
  const names = new Map<string, number>();
  for (const one of source.tables) names.set(one.name, (names.get(one.name) ?? 0) + 1);
  const more = source.total - source.tables.length;
  const quiet = "px-2 pb-2 text-caption text-muted-foreground";
  const inline = "font-emphasis text-foreground underline underline-offset-4";
  const empty = () => {
    if (source.state === "partial") return t("partial");
    if (source.state === "missing") return t("missing");
    if (source.state === "unread") {
      return onRead === null ? (
        t("unread")
      ) : (
        <button type="button" disabled={reading} className={inline} onClick={onRead}>
          {t(reading ? "readingTables" : "readTables")}
        </button>
      );
    }
    return source.adds === "screen" && onRead !== null ? (
      <Link href={workspaceHref(slug, `/connections/${source.id}`)} {...away} className={inline}>
        {t("askTables")}
      </Link>
    ) : (
      t("noTables")
    );
  };
  return (
    <section>
      <h3 className="sticky top-0 layer-sticky flex bg-background">
        <button
          type="button"
          aria-expanded={open}
          disabled={fixed}
          title={source.name}
          className="flex h-touch min-w-0 flex-1 items-center gap-1.5 rounded-theme px-2 enabled:hover:bg-accent enabled:hover:text-accent-foreground md:h-8"
          onClick={onToggle}
        >
          <ChevronRight
            aria-hidden
            className={`size-3.5 shrink-0 text-muted-foreground motion-colors ${open ? "rotate-90" : ""}`}
          />
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex h-5 min-w-0 flex-1 flex-wrap content-start items-baseline justify-between gap-x-2 overflow-hidden text-left">
            <span className="max-w-full truncate font-strong">{source.name}</span>
            {kind === source.name ? null : (
              <span className="text-caption font-regular text-muted-foreground">{kind}</span>
            )}
          </span>
        </button>
      </h3>
      {!open ? null : source.tables.length === 0 ? (
        <>
          {failure === null || reading ? null : (
            <div role="alert" className="px-2 pb-2 text-caption text-danger">
              {typeof failure === "string" ? failure : <SourceHelpBlock help={failure} />}
            </div>
          )}
          <p className={quiet}>{empty()}</p>
        </>
      ) : (
        <>
          <ul className="pb-1.5">
            {source.tables.map((one) => (
              <TableRow
                key={JSON.stringify(one.path)}
                table={one}
                name={(names.get(one.name) ?? 0) > 1 ? one.path.join(".") : one.name}
                pressed={sameTable(table, source.id, one.path)}
                onChoose={() => onChoose(one.path)}
              />
            ))}
          </ul>
          {more > 0 ? <p className={quiet}>{t("moreTables", { count: more })}</p> : null}
        </>
      )}
    </section>
  );
}

function TableRow({
  table,
  name,
  pressed,
  onChoose,
}: {
  table: SourceTable;
  name: string;
  pressed: boolean;
  onChoose: () => void;
}) {
  const t = useTranslations("bring");
  const format = useAppFormat();
  const have = table.datasetId !== null;
  const Icon = have ? Check : Table2;
  const ink = pressed ? "text-primary" : "text-muted-foreground";
  return (
    <li className={`rounded-theme ${pressed ? "bg-primary/10" : "hover:bg-accent"}`}>
      <button
        type="button"
        aria-pressed={pressed}
        title={table.path.join(".")}
        className="flex h-touch w-full min-w-0 items-center gap-2 rounded-theme px-2 text-left md:h-7"
        onClick={onChoose}
      >
        <Icon aria-hidden className={`size-4 shrink-0 ${ink}`} />
        <span
          className={`min-w-0 flex-1 truncate ${have && !pressed ? "text-muted-foreground" : ""}`}
        >
          {name}
        </span>
        <span className={`numeric shrink-0 text-caption ${ink}`}>
          {have
            ? t("have")
            : table.rows === null
              ? null
              : t("rowCount", { written: format.number(table.rows), rows: table.rows })}
        </span>
      </button>
    </li>
  );
}
