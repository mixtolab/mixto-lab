"use client";

/**
 * What is chosen on the map, tried with its data (ADR 0360): a measure by whatever separates it, a
 * join with the keys that find nothing, a table with its rows, what a column brings.
 */
import type { DatasetColumn } from "@mixto/core";
import type { DataModel, DataModelRelation } from "@mixto/core/data-model";
import type { WidgetFormat } from "@mixto/widgets";
import { Link2, Link2Off, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { ResultsGrid, type TableEnvironment } from "@/components/datasets/results-grid";
import { buttonSecondary } from "@/components/forms/classes";
import { Segmented } from "@/components/workbench/segmented";
import type { RunResponseDto } from "@/lib/dataset-api";
import type { DatasetClient } from "@/lib/dataset-client";
import { shownColumns } from "@/lib/dataset-table/table-data";
import type { Offer } from "@/lib/model-map/changes";
import { figureText, numberIn } from "@/lib/model-map/figure-text";
import type { MapTable } from "@/lib/model-map/graph";
import {
  type AskedCut,
  columnAsked,
  joinAsked,
  measureBy,
  SPREAD,
} from "@/lib/model-map/questions";
import type { EditorModelField } from "@/lib/page-editor/model";
import { useAppFormat } from "@/lib/use-format";
import { AnswerBars } from "./answer-bars";
import { levelName } from "./model-strip";
import { ReadingState } from "./reading-state";
import { type Desk, useAnswers } from "./use-model-figures";

export interface TestTools {
  readonly desk: Desk;
  readonly model: DataModel;
  readonly format: WidgetFormat;
}

const Line = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-control flex-wrap items-center gap-x-3 gap-y-2">{children}</div>
);

// ── A measure ──────────────────────────────────────────────────────────────────────────

const pill =
  "inline-flex h-control shrink-0 items-center rounded-pill border bg-surface px-3 text-support text-surface-foreground motion-colors hover:bg-accent hover:text-accent-foreground aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary md:h-8";

/** The levels that fit side by side, if the cut has them. */
const LEVELS = ["day", "week", "month", "quarter", "year"];

export function MeasureTest({
  tools: { desk, model, format },
  measure,
  title,
  cuts,
  figure,
  cut,
  onCut,
}: {
  tools: TestTools;
  measure: string;
  title: string;
  /** What separates it. */
  cuts: readonly EditorModelField[];
  figure: string;
  /** The one that was chosen, also for another measure. */
  cut: AskedCut | null;
  onCut: (cut: AskedCut) => void;
}) {
  const t = useTranslations("models.map");
  const data = useTranslations("models.data");
  const field =
    cuts.find((one) => one.name === cut?.dimension) ??
    // A name says more at a glance than a date without a story.
    cuts.find((one) => one.levels.length === 0) ??
    cuts[0];
  const levels = field?.levels ?? [];
  const level =
    levels.find((one) => one.name === cut?.level)?.name ??
    (field?.name === cut?.dimension && !field?.levelRequired && cut?.level === undefined
      ? undefined
      : (levels.find((one) => one.name === "month")?.name ?? levels.at(-1)?.name));
  const by = field?.name;
  const asked = useMemo(
    () =>
      by === undefined
        ? []
        : [measureBy(model, measure, { dimension: by, ...(level === undefined ? {} : { level }) })],
    [model, measure, by, level],
  );
  const [reading] = useAnswers(desk, "test", asked);
  const [question] = asked;
  const shownLevels = levels.filter((one) => LEVELS.includes(one.name));
  return (
    <>
      {/* With little room, what separates it goes under its name and its figure. */}
      <div className="@container">
        <div className="flex min-h-control flex-wrap items-center gap-x-3 gap-y-2 @3xl:flex-nowrap">
          <h2 className="min-w-0 truncate font-strong @3xl:shrink-0">{title}</h2>
          <div className="order-last flex w-full min-w-0 items-center gap-3 @3xl:order-none @3xl:w-auto @3xl:flex-1">
            {cuts.length === 0 ? null : (
              <fieldset className="flex min-w-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none]">
                <legend className="sr-only">{t("byWhat")}</legend>
                <span aria-hidden className="mr-1 text-muted-foreground">
                  {t("by")}
                </span>
                {cuts.map((one) => (
                  <button
                    key={one.name}
                    type="button"
                    aria-pressed={one.name === by}
                    className={pill}
                    onClick={() => onCut({ dimension: one.name })}
                  >
                    {one.label}
                  </button>
                ))}
              </fieldset>
            )}
            {by === undefined || shownLevels.length < 2 ? null : (
              <span className="shrink-0">
                <Segmented
                  label={t("every")}
                  options={shownLevels.map((one) => ({
                    value: one.name,
                    label: one.label ?? levelName(data, one.name),
                  }))}
                  value={level ?? ""}
                  onChange={(name) => onCut({ dimension: by, level: name })}
                />
              </span>
            )}
          </div>
          <span className="numeric ml-auto shrink-0 text-title font-strong">{figure}</span>
        </div>
      </div>
      {question === undefined ? (
        <p className="py-4 text-muted-foreground">{t("nothingSeparates")}</p>
      ) : reading?.kind === "ready" ? (
        <AnswerBars
          answer={reading.answer}
          measure={measure}
          title={title}
          dated={level !== undefined}
          format={format}
        />
      ) : (
        <ReadingState desk={desk} asked={question} reading={reading} />
      )}
    </>
  );
}

// ── A join ─────────────────────────────────────────────────────────────────────────────

/** How many keys that find nothing are seen before those that do. */
const ORPHANS_SHOWN = 5;
/** How many columns of the other table say which row it is. */
const BRINGS = 2;

/** What tells a person which row it is: its names, before anything else. */
function namesOf(table: MapTable | undefined, keys: readonly string[]) {
  const others = [...(table?.used ?? []), ...(table?.unused ?? [])].filter(
    (one) => !keys.includes(one.name) && !one.hidden && !one.missing,
  );
  const text = others.filter((one) => one.type === "text" && !one.joins);
  return (text.length > 0 ? text : others.filter((one) => one.type !== "json")).slice(0, BRINGS);
}

export function JoinTest({
  tools: { desk, model, format },
  name,
  relation,
  from,
  to,
}: {
  tools: TestTools;
  /** `null`: nobody accepted it yet, and it is tried all the same. */
  name: string | null;
  relation: DataModelRelation;
  from: MapTable | undefined;
  to: MapTable | undefined;
}) {
  const t = useTranslations("models.map");
  const app = useAppFormat();
  const shown = useMemo(
    () =>
      namesOf(
        to,
        relation.on.map((one) => one.to),
      ),
    [to, relation],
  );
  const asked = useMemo(
    () =>
      joinAsked(
        model,
        name,
        relation,
        shown.map((one) => one.name),
      ),
    [model, name, relation, shown],
  );
  const parts = useMemo(() => [asked.total, asked.orphans, asked.matches], [asked]);
  const [total, orphans, matches] = useAnswers(desk, "test", parts);
  const labels = (table: MapTable | undefined, names: readonly string[]) =>
    names.map(
      (one) =>
        [...(table?.used ?? []), ...(table?.unused ?? [])].find((own) => own.name === one)?.label ??
        one,
    );
  const keys = labels(
    from,
    relation.on.map((one) => one.from),
  );
  const otherKeys = labels(
    to,
    relation.on.map((one) => one.to),
  );
  const fromTitle = from?.title ?? relation.from;
  const toTitle = to?.title ?? relation.to;
  if (total?.kind !== "ready" || orphans?.kind !== "ready" || matches?.kind !== "ready") {
    const waiting = ([total, orphans, matches] as const).findIndex((one) => one?.kind !== "ready");
    const reading = [total, orphans, matches][waiting];
    const repeats = reading?.kind === "failed" && reading.reason === "relation_key_not_unique";
    return (
      <>
        <Line>
          <h2 className="font-strong">{t("joined", { from: fromTitle, to: toTitle })}</h2>
        </Line>
        <ReadingState
          desk={desk}
          asked={parts[waiting] ?? asked.total}
          reading={reading}
          failed={
            repeats ? t("keyRepeats", { column: app.list(otherKeys), table: toTitle }) : undefined
          }
        />
      </>
    );
  }
  const at = (answer: typeof total.answer, column: string) =>
    answer.columns.findIndex((one) => one.name === column);
  const rowsAt = at(orphans.answer, asked.rows);
  const all = numberIn(total.answer.rows[0]?.[at(total.answer, asked.rows)]);
  const lost = orphans.answer.rows.reduce((sum, row) => sum + numberIn(row[rowsAt]), 0);
  const written = (answer: typeof total.answer, row: readonly unknown[], column: string) => {
    const index = at(answer, column);
    return figureText(format.environment, answer.columns[index], row[index]) ?? "–";
  };
  const line = (
    answer: typeof total.answer,
    row: readonly unknown[],
    index: number,
    off: boolean,
  ) => {
    const rest = answer.restRow === index;
    return (
      <tr key={`${off} ${index}`} className={`border-t ${off ? "text-danger" : ""}`}>
        {asked.from.map((column, position) => (
          <td key={column} className="truncate px-3 py-1.5">
            {rest ? (position === 0 ? t("others") : "") : written(answer, row, column)}
          </td>
        ))}
        <td className="w-10 px-3 py-1.5">
          {off ? (
            <Link2Off aria-label={t("noMatch")} className="size-3.5" />
          ) : (
            <Link2 aria-label={t("match")} className="size-3.5 text-primary" />
          )}
        </td>
        {off ? (
          <td colSpan={Math.max(1, shown.length)} className="truncate px-3 py-1.5">
            {t("notIn", { table: toTitle })}
          </td>
        ) : (
          (asked.brings.length === 0 ? asked.from : asked.brings).map((column) => (
            <td key={column} className="truncate px-3 py-1.5">
              {written(answer, row, column)}
            </td>
          ))
        )}
        <td className="numeric px-3 py-1.5 text-right">
          {app.number(numberIn(row[at(answer, asked.rows)]))}
        </td>
      </tr>
    );
  };
  const lostRows = orphans.answer.rows;
  return (
    <>
      <Line>
        <h2 className="font-strong">
          {lost === 0
            ? t("allMatch", { total: app.number(all) })
            : t("someMatch", { matched: app.number(all - lost), total: app.number(all) })}
        </h2>
        {lost === 0 ? null : (
          <p className="text-muted-foreground">
            {t("left", { rows: lost, written: app.number(lost), from: fromTitle, to: toTitle })}
          </p>
        )}
      </Line>
      <div className="mt-2 overflow-x-auto rounded-theme-large border">
        <table className="w-full min-w-md table-fixed text-support">
          <thead className="text-left text-caption text-muted-foreground">
            <tr className="h-8">
              {keys.map((label, position) => (
                <th key={asked.from[position]} scope="col" className="truncate px-3 font-regular">
                  {label}
                </th>
              ))}
              <th className="w-10" />
              {(shown.length === 0 ? otherKeys : shown.map((one) => one.label)).map((label) => (
                <th key={label} scope="col" className="truncate px-3 font-regular">
                  {label}
                </th>
              ))}
              <th scope="col" className="w-24 px-3 text-right font-regular">
                {t("rowsHead")}
              </th>
            </tr>
          </thead>
          <tbody>
            {lostRows
              .map((row, index) => ({ row, index }))
              // The others together are always said, however many are shown.
              .filter(({ index }) => index < ORPHANS_SHOWN || index === orphans.answer.restRow)
              .map(({ row, index }) => line(orphans.answer, row, index, true))}
            {matches.answer.rows.map((row, index) => line(matches.answer, row, index, false))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ── A column ───────────────────────────────────────────────────────────────────────────

export function ColumnTest({
  tools: { desk, model, format },
  table,
  column,
}: {
  tools: TestTools;
  table: string;
  column: Pick<DatasetColumn, "name" | "type"> & { readonly label: string };
}) {
  const t = useTranslations("models.map");
  const { name, type } = column;
  const asked = useMemo(
    () => columnAsked(model, table, { name, type }),
    [model, table, name, type],
  );
  const parts = useMemo(() => [asked.asked], [asked]);
  const [reading] = useAnswers(desk, "test", parts);
  const head = (
    <Line>
      <h2 className="font-strong">{column.label}</h2>
      {asked.kind === "values" ? (
        <span className="text-muted-foreground">{t("rowsOfEach")}</span>
      ) : null}
    </Line>
  );
  if (reading?.kind !== "ready") {
    return (
      <>
        {head}
        <ReadingState desk={desk} asked={asked.asked} reading={reading} />
      </>
    );
  }
  const { answer } = reading;
  if (asked.kind === "values") {
    return (
      <>
        {head}
        <AnswerBars
          answer={answer}
          measure={asked.rows}
          title={t("rowsHead")}
          dated={type === "date" || type === "datetime"}
          format={format}
        />
      </>
    );
  }
  const [row] = answer.rows;
  const said = (measure: string) => {
    const index = answer.columns.findIndex((one) => one.name === measure);
    return figureText(format.environment, answer.columns[index], row?.[index]) ?? "–";
  };
  return (
    <>
      {head}
      <dl className="flex flex-wrap gap-x-12 gap-y-4 py-4">
        {(asked.kind === "spread" ? SPREAD : (["filled"] as const)).map((measure) => (
          <div key={measure} className="flex flex-col gap-0.5">
            <dt className="text-caption text-muted-foreground">{t(`figures.${measure}`)}</dt>
            <dd className="numeric text-title font-strong">{said(measure)}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

// ── A table ────────────────────────────────────────────────────────────────────────────

type Rows =
  | { readonly kind: "ready"; readonly answer: RunResponseDto }
  | { readonly kind: "loading" | "unkept" | "failed" };

export function TableTest({
  client,
  title,
  datasetId,
  params,
  columns,
  environment,
  onColumn,
}: {
  client: DatasetClient;
  title: string;
  datasetId: string;
  params: Readonly<Record<string, unknown>> | undefined;
  columns: readonly DatasetColumn[];
  environment: TableEnvironment;
  onColumn: (column: string) => void;
}) {
  const t = useTranslations("models.map");
  const [rows, setRows] = useState<Rows>({ kind: "loading" });
  /** The person asked to read it, though it costs. */
  const [asked, setAsked] = useState(false);
  const values = JSON.stringify(params ?? {});
  useEffect(() => {
    const controller = new AbortController();
    setRows({ kind: "loading" });
    void client
      .run(
        {
          datasetId,
          source: "published",
          params: JSON.parse(values) as Record<string, unknown>,
          unasked: !asked,
          skipDateReview: true,
        },
        controller.signal,
      )
      .then((response) => {
        if (controller.signal.aborted) return;
        setRows(
          response.ok
            ? { kind: "ready", answer: response.value }
            : { kind: response.reason === "nothing_kept" ? "unkept" : "failed" },
        );
      });
    return () => controller.abort();
  }, [client, datasetId, values, asked]);
  return (
    <>
      <Line>
        <h2 className="font-strong">{t("rowsOf", { table: title })}</h2>
      </Line>
      {rows.kind === "ready" ? (
        <div className="mt-2 h-50 overflow-hidden rounded-theme-large border">
          <ResultsGrid
            columns={rows.answer.columns}
            shown={shownColumns(rows.answer.columns, columns)}
            rows={rows.answer.rows}
            environment={environment}
            onSelect={onColumn}
          />
        </div>
      ) : (
        <div role="status" className="flex flex-col items-start gap-3 py-4 text-muted-foreground">
          <p>
            {t(rows.kind === "loading" ? "reading" : rows.kind === "unkept" ? "costs" : "notRead")}
          </p>
          {rows.kind === "loading" ? null : (
            <button type="button" className={buttonSecondary} onClick={() => setAsked(true)}>
              {t(rows.kind === "unkept" ? "read" : "retry")}
            </button>
          )}
        </div>
      )}
    </>
  );
}

// ── Nothing measured yet ───────────────────────────────────────────────────────────────

/** The first measures, each one with its figure: touching one puts it in the model. */
export function OfferTest({
  desk,
  model,
  offers,
  format,
  onTake,
}: {
  desk: Desk;
  /** With all of them in it. */
  model: DataModel;
  offers: readonly Offer[];
  format: WidgetFormat;
  onTake: (offer: Offer) => void;
}) {
  const t = useTranslations("models.map");
  const parts = useMemo(
    () => [{ document: model, question: { measures: offers.map((one) => one.name) } }],
    [model, offers],
  );
  const [reading] = useAnswers(desk, "test", parts);
  const answer = reading?.kind === "ready" ? reading.answer : null;
  return (
    <>
      <Line>
        <h2 className="font-strong">{t("whatToMeasure")}</h2>
        <p className="text-muted-foreground">{t("takeOne")}</p>
      </Line>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-2 py-3">
        {offers.map((offer) => {
          const index = answer?.columns.findIndex((one) => one.name === offer.name) ?? -1;
          return (
            <li key={offer.name}>
              <button
                type="button"
                className="flex h-control w-full min-w-0 items-center gap-2 rounded-theme border bg-surface px-3 text-left text-support text-surface-foreground motion-colors hover:border-primary"
                onClick={() => onTake(offer)}
              >
                <Plus aria-hidden className="size-3.5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 truncate">{offer.label}</span>
                <span className="numeric shrink-0 font-emphasis">
                  {figureText(
                    format.environment,
                    answer?.columns[index],
                    answer?.rows[0]?.[index],
                  ) ?? ""}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
