"use client";

/**
 * A model with its figures and its tables, or the tables of no model (ADR 0389). It asks for its
 * figures when it comes into sight, and for nothing that charges for reading.
 */
import { emptyDataModel } from "@mixto/core/data-model";
import type { FormatEnvironment } from "@mixto/core/format";
import { Boxes, ClockAlert, Table2, Waypoints } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { figureOr } from "@/components/models/shared";
import { useModelFigures, useReadings } from "@/components/models/use-model-figures";
import { useNearViewport } from "@/components/viewer/use-near-viewport";
import type { PlaceBlock, PlaceRow } from "@/lib/data-place/blocks";
import type { PlaceModel } from "@/lib/data-place/place";
import { createModelClient } from "@/lib/model-client";
import { modelPath } from "@/lib/model-map/address";
import { workspaceHref } from "@/lib/nav";
import { useAppFormat } from "@/lib/use-format";
import { DataRow, Marked } from "./data-row";

/** With more tables than these, the others are asked for. */
const ROWS = 12;

export interface BlockProps {
  readonly slug: string;
  readonly block: PlaceBlock;
  /** What is searched, as it is compared. */
  readonly wanted: string;
  readonly environment: FormatEnvironment;
  readonly now: Date;
  /** They change the data. Without it, they look at it and use it (ADR 0393). */
  readonly canEdit: boolean;
}

const MINUTE_MS = 60_000;

/** How long ago something was. Less than a minute is just now: nobody waits for the seconds. */
export function useAgo(now: Date): (at: string) => string {
  const format = useAppFormat();
  const t = useTranslations("data");
  return (at) => {
    const when = new Date(at);
    return now.getTime() - when.getTime() < MINUTE_MS ? t("justNow") : format.relative(when, now);
  };
}

function Frame({
  name,
  icon: Icon,
  title,
  about,
  action = null,
  children,
}: {
  name: string;
  icon: typeof Boxes;
  title: ReactNode;
  about: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={name}
      data-enter="panel"
      className="@container overflow-hidden rounded-theme-large border bg-card text-card-foreground"
    >
      <header className="flex h-12 items-center gap-2 pr-2 pl-4 text-body">
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="min-w-0 truncate font-strong">{title}</h2>
        <p className="min-w-0 flex-1 truncate text-support text-muted-foreground @max-lg:invisible">
          {about}
        </p>
        {action}
      </header>
      {children}
    </section>
  );
}

function Rows({
  slug,
  rows,
  left,
  onMore,
  wanted,
  counted,
  ago,
  name,
}: {
  slug: string;
  rows: readonly PlaceRow[];
  /** How many more there are. */
  left: number;
  onMore: () => void;
  wanted: string;
  counted: (row: PlaceRow) => { readonly rows: string | null; readonly readAt: string | null };
  ago: (at: string) => string;
  name: string;
}) {
  const t = useTranslations("data");
  if (rows.length === 0) return null;
  const said = rows.some((row) => row.rowOf.length > 0);
  return (
    <>
      <ul aria-label={t("tablesOf", { name })}>
        {rows.map((row) => {
          const { rows: text, readAt } = counted(row);
          const { table } = row;
          const at = readAt ?? (table?.saved ? table.readAt : null);
          return (
            <DataRow
              key={row.key}
              slug={slug}
              row={row}
              wanted={wanted}
              keyed={said}
              rows={text}
              age={
                table?.state === "failed" ? (
                  <span className="text-danger">{t("failed")}</span>
                ) : at !== null ? (
                  table?.state === "late" ? (
                    <span className="flex items-center justify-end gap-1 text-foreground">
                      <ClockAlert aria-label={t("late")} className="size-3.5 text-warning" />
                      {ago(at)}
                    </span>
                  ) : (
                    ago(at)
                  )
                ) : table?.saved ? (
                  t("unread")
                ) : table?.published ? (
                  t("live")
                ) : null
              }
            />
          );
        })}
      </ul>
      {left > 0 ? (
        <button
          type="button"
          className="h-control w-full border-t text-support text-muted-foreground motion-colors hover:bg-muted hover:text-foreground"
          onClick={onMore}
        >
          {t("more", { count: left })}
        </button>
      ) : null}
    </>
  );
}

const NONE = emptyDataModel();

function ModelBlock({
  slug,
  block: { measures, rows, without },
  model,
  wanted,
  environment,
  now,
  canEdit,
}: BlockProps & { model: PlaceModel }) {
  const t = useTranslations("data");
  const map = useTranslations("models.map");
  const ago = useAgo(now);
  const client = useMemo(() => createModelClient(slug), [slug]);
  const desk = useReadings(client, model.id, canEdit ? null : model.document);
  const frame = useRef<HTMLDivElement>(null);
  const near = useNearViewport(frame);
  const [all, setAll] = useState(false);
  const shown = all || wanted !== "" ? rows : rows.slice(0, ROWS);
  const said = JSON.stringify({
    measures: measures.map((one) => one.name),
    tables: shown.flatMap((one) => (one.inModel === null ? [] : [one.inModel])),
  });
  // The same while it says the same: a new one would be asked for again.
  const only = useMemo(() => JSON.parse(said), [said]);
  const figures = useModelFigures(
    desk,
    near && model.document !== null ? model.document : NONE,
    environment,
    only,
  );
  const reading = !near || figures.reading;
  const unread = new Set(
    figures.waiting.flatMap(({ asked }) => asked.question.measures.map((one) => one)),
  );
  const [first] = model.pages.seen;
  const path = (place: Parameters<typeof modelPath>[1] = null) =>
    workspaceHref(slug, modelPath(model.id, place));
  return (
    <div ref={frame}>
      <Frame
        name={model.name}
        icon={Boxes}
        title={
          <Link href={path()} className="hover:underline">
            <Marked text={model.name} wanted={wanted} />
          </Link>
        }
        about={
          !model.published
            ? t("modelUnpublished")
            : first === undefined
              ? t("inPages", { count: model.pages.total })
              : t("inPage", { name: first.name, more: model.pages.total - 1 })
        }
        action={
          <Link
            href={path()}
            aria-label={t("openModelOf", { name: model.name })}
            className="inline-flex h-control shrink-0 items-center gap-1.5 rounded-theme px-2.5 text-support font-emphasis motion-colors hover:bg-accent hover:text-accent-foreground md:h-8"
          >
            <Waypoints aria-hidden className="size-4" />
            {t("openModel")}
          </Link>
        }
      >
        {measures.length === 0 ? null : (
          <ul
            aria-label={t("figuresOf", { name: model.name })}
            className="grid grid-cols-2 border-t py-1 @xl:grid-cols-4"
          >
            {measures.map((one) => {
              const figure = figures.measures.get(one.name);
              return (
                <li key={one.name} className="min-w-0 @xl:border-l @xl:first:border-l-0">
                  <Link
                    href={path({ kind: "measure", name: one.name })}
                    className="flex flex-col px-4 py-2 motion-colors hover:bg-muted"
                  >
                    <span className="truncate text-caption text-muted-foreground">
                      <Marked text={one.title} wanted={wanted} />
                    </span>
                    {figure === undefined && !reading ? (
                      <span
                        className={`flex h-7 items-center text-support ${figures.failed.has(one.name) ? "text-danger" : "text-muted-foreground"}`}
                      >
                        {t(
                          unread.has(one.name)
                            ? "notRead"
                            : figures.failed.has(one.name)
                              ? "notCalculated"
                              : "noFigure",
                        )}
                      </span>
                    ) : (
                      <span
                        data-enter="figure"
                        className={`numeric flex h-7 items-center truncate text-title font-strong ${figure === undefined ? "text-muted-foreground" : ""}`}
                      >
                        {figureOr(figure, reading)}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {without !== "measures" || wanted !== "" || !canEdit ? null : (
          <Link
            href={path({ kind: "new-measure" })}
            className="flex h-control items-center border-t px-4 text-support text-muted-foreground hover:underline"
          >
            {t("noMeasures")}
          </Link>
        )}
        <Rows
          slug={slug}
          rows={shown}
          left={rows.length - shown.length}
          onMore={() => setAll(true)}
          wanted={wanted}
          ago={ago}
          name={model.name}
          counted={(row) => {
            const count = row.inModel === null ? undefined : figures.tables.get(row.inModel);
            return {
              rows:
                count?.text == null
                  ? row.table !== null && reading
                    ? "…"
                    : null
                  : map("rows", { written: count.text, rows: count.rows ?? 0 }),
              readAt: count?.readAt ?? null,
            };
          }}
        />
        {without === "tables" ? (
          <Link
            href={path()}
            className="flex h-control items-center border-t px-4 text-support text-muted-foreground hover:underline"
          >
            {t("noTables")}
          </Link>
        ) : null}
      </Frame>
    </div>
  );
}

function LooseBlock({ slug, block: { rows }, wanted, now }: BlockProps) {
  const t = useTranslations("data");
  const map = useTranslations("models.map");
  const format = useAppFormat();
  const ago = useAgo(now);
  const [all, setAll] = useState(false);
  const shown = all || wanted !== "" ? rows : rows.slice(0, ROWS);
  return (
    <Frame name={t("loose")} icon={Table2} title={t("loose")} about={t("looseAbout")}>
      <Rows
        slug={slug}
        rows={shown}
        left={rows.length - shown.length}
        onMore={() => setAll(true)}
        wanted={wanted}
        ago={ago}
        name={t("loose")}
        counted={({ table }) => {
          const last = table?.rows ?? null;
          if (last === null) return { rows: null, readAt: null };
          const written = map("rows", { written: format.number(last.count), rows: last.count });
          return { rows: last.more ? t("moreThan", { rows: written }) : written, readAt: null };
        }}
      />
    </Frame>
  );
}

export function DataBlock(props: BlockProps) {
  const { model } = props.block;
  return model === null ? <LooseBlock {...props} /> : <ModelBlock {...props} model={model} />;
}
