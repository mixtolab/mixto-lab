"use client";

/**
 * A table for whoever uses it and does not change it (ADR 0393): its rows, which ones are looked at,
 * what each column is, and the way to ask for a change. It reads what is published, never the query.
 */
import type { DatasetColumn, DatasetDefinition } from "@mixto/core";
import { iconButtonClass } from "@mixto/ui";
import { RotateCw, Square, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { AskData } from "@/components/data-requests/ask-data";
import { buttonSecondary } from "@/components/forms/classes";
import { DataGlyph } from "@/components/workbench/data-glyph";
import { sourceIcon } from "@/components/workbench/data-tree";
import { Strip, StripLine, StripPart, StripSaid } from "@/components/workbench/strip";
import { Workbench, WorkbenchBar } from "@/components/workbench/workbench";
import type { DatasetSummaryDto, RunResponseDto } from "@/lib/dataset-api";
import {
  type ApiFailure,
  createDatasetClient,
  errorKey,
  type ReadConfirmationAsk,
} from "@/lib/dataset-client";
import { datetimesSeen } from "@/lib/dataset-table/looking";
import { shownColumns } from "@/lib/dataset-table/table-data";
import { exampleOf } from "@/lib/dataset-table/write-value";
import { workspaceHref } from "@/lib/nav";
import type { EditorDataset, EditorModel } from "@/lib/page-editor/model";
import { buildRunParams, type RunInputs } from "@/lib/parameter-form";
import { useAppFormat } from "@/lib/use-format";
import { ReadConfirmNotice } from "./estimate-notice";
import { LooksLine, LooksProblem } from "./looks-line";
import { ResultsGrid, type TableEnvironment } from "./results-grid";
import { NoRows, ReadingRows } from "./rows-states";
import { RunFailureList, StaleNotice } from "./run-info";
import { RunParameters } from "./run-parameters";
import { SchemaChangeNotice } from "./schema-change-notice";
import { TableData } from "./table-data";
import { useLooks } from "./use-looks";
import { useMinute } from "./use-table-state";

type Problem =
  | { readonly kind: "failed"; readonly failure: ApiFailure }
  | {
      readonly kind: "values";
      readonly key: "invalidParameters" | "missingParameters";
      readonly names: string;
    }
  | { readonly kind: "confirm"; readonly ask: ReadConfirmationAsk };

/** What is seen, with what was asked for to bring it and when it left the source. */
interface Read {
  readonly answer: RunResponseDto;
  readonly params: Record<string, unknown>;
  readonly at: Date;
}

export function DatasetView({
  slug,
  dataset,
  definition,
  datasets,
  models,
  environment,
  startColumn,
}: {
  slug: string;
  dataset: DatasetSummaryDto;
  /** What is published of it: its columns and the values it asks for. */
  definition: Pick<DatasetDefinition, "columns" | "parameters">;
  datasets: readonly EditorDataset[];
  models: readonly EditorModel[];
  environment: TableEnvironment;
  startColumn: string | null;
}) {
  const t = useTranslations("datasets");
  const table = useTranslations("datasets.table");
  const data = useTranslations("pages.data");
  const asks = useTranslations("dataRequests");
  const format = useAppFormat();
  const client = useMemo(() => createDatasetClient(slug), [slug]);
  const { columns, parameters } = definition;
  const [selected, setSelected] = useState<string | null>(startColumn);
  const [listed, setListed] = useState(false);
  const [inputs, setInputs] = useState<RunInputs>({});
  const [read, setRead] = useState<Read | null>(null);
  const [unread, setUnread] = useState<"costs" | "values" | "stopped" | "failed" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [reading, setReading] = useState(false);
  const asking = useRef<AbortController | null>(null);

  /** `unasked`: nobody asked for it, so it does not go to a source that charges for reading. */
  const bring = async (
    how: { unasked?: true; confirmRead?: { bytesRead: number | null } } = {},
  ) => {
    asking.current?.abort();
    const { params, missing, invalid } = buildRunParams(parameters, inputs);
    const wrong = invalid.length > 0 ? invalid : missing;
    setProblem(null);
    if (wrong.length > 0) {
      if (read === null) setUnread("values");
      if (how.unasked) return;
      const key = invalid.length > 0 ? "invalidParameters" : "missingParameters";
      return setProblem({ kind: "values", key, names: wrong.join(", ") });
    }
    const controller = new AbortController();
    asking.current = controller;
    setReading(true);
    const answer = await client.run(
      { datasetId: dataset.id, source: "published", params, skipDateReview: true, ...how },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    setReading(false);
    if (answer.ok) {
      const { saved, ageSeconds } = answer.value;
      const at = saved ? new Date(saved.readAt) : new Date(Date.now() - (ageSeconds ?? 0) * 1000);
      setUnread(null);
      return setRead({ answer: answer.value, params, at });
    }
    if (answer.confirm) return setProblem({ kind: "confirm", ask: answer.confirm });
    if (answer.reason === "nothing_kept") return setUnread("costs");
    setUnread("failed");
    setProblem({ kind: "failed", failure: answer });
  };
  const stop = () => {
    asking.current?.abort();
    setReading(false);
    if (read === null) setUnread("stopped");
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on opening the table
  useEffect(() => {
    void bring({ unasked: true });
    return () => asking.current?.abort();
  }, []);

  const answer = read?.answer ?? null;
  const shown = useMemo(() => shownColumns(answer?.columns ?? null, columns), [answer, columns]);
  const looking = useLooks(
    answer,
    answer?.findable === true && read !== null
      ? (looks, confirmRead, signal) =>
          client.run(
            {
              datasetId: dataset.id,
              source: "published",
              params: read.params,
              looks,
              datetimes: answer === null ? {} : datetimesSeen(answer),
              skipDateReview: true,
              ...(confirmRead === undefined ? {} : { confirmRead }),
            },
            signal,
          )
      : null,
  );
  const looks: typeof looking = {
    ...looking,
    choose: (at, next) => {
      setSelected(null);
      looking.choose(at, next);
    },
  };
  const column = shown.find((one) => one.name === selected) ?? null;
  const isLooking = column === null && looks.chosen.length > 0;
  const choose = (name: string) => setSelected((before) => (before === name ? null : name));
  const now = useMinute();
  const source = datasets.find((one) => one.id === dataset.id)?.source ?? null;

  const ask = (
    <AskData
      slug={slug}
      wanted={{
        kind: "change",
        about: {
          kind: "dataset",
          id: dataset.id,
          ...(column === null ? {} : { part: column.name }),
        },
        name: dataset.name,
        part: column === null ? undefined : (column.label ?? column.name),
      }}
      trigger={
        <button type="button" className={`shrink-0 ${buttonSecondary}`}>
          {asks("ask.change")}
        </button>
      }
    />
  );
  const again = reading ? (
    <button
      type="button"
      className="inline-flex h-control shrink-0 items-center gap-1.5 rounded-theme px-2.5 text-support font-emphasis hover:bg-accent hover:text-accent-foreground"
      onClick={stop}
    >
      <Square aria-hidden className="size-3.5" />
      {table("stop")}
    </button>
  ) : (
    <button
      type="button"
      aria-label={table("readAgain")}
      title={table("readAgain")}
      className={iconButtonClass("ghost")}
      onClick={() => void bring()}
    >
      <RotateCw aria-hidden className="size-4" />
    </button>
  );
  const Source = sourceIcon(source);
  const from = source?.name ?? table("otherTables");

  const strip = () => {
    if (isLooking) return <LooksLine looks={looks} shown={shown} environment={environment} />;
    if (column !== null) {
      return (
        <>
          <SeenColumn column={column} example={exampleOf(answer, shown, column, environment)} />
          {ask}
          <button
            type="button"
            className={`shrink-0 ${buttonSecondary}`}
            onClick={() => setSelected(null)}
          >
            {table("done")}
          </button>
        </>
      );
    }
    return (
      <>
        <StripSaid
          of={
            <StripPart name={table("from")}>
              <span className="inline-flex items-center gap-1.5">
                <Source aria-hidden className="size-4 text-muted-foreground" />
                {from}
              </span>
            </StripPart>
          }
        >
          <span className="md:hidden">{from}. </span>
          {asks("canUse.dataset")}
        </StripSaid>
        <div className="flex shrink-0 items-center gap-1">
          {read === null || reading ? null : (
            <span className="text-caption text-muted-foreground max-xl:hidden">
              {table("readAt", {
                when: format.relative(
                  read.at,
                  new Date(Math.max(now.getTime(), read.at.getTime())),
                ),
              })}
            </span>
          )}
          {again}
        </div>
        {ask}
      </>
    );
  };

  return (
    <Workbench
      flush
      bar={
        <WorkbenchBar
          back={workspaceHref(slug, "/data")}
          backLabel={t("header.back")}
          title={
            <h1 className="min-w-0 truncate px-1 text-body-large font-strong">{dataset.name}</h1>
          }
          state={
            answer === null ? null : (
              <span className="numeric">
                {table(answer.truncated ? "firstRows" : "rowCount", {
                  rows: answer.rows.length,
                  written: format.number(answer.rows.length),
                })}
              </span>
            )
          }
          tools={null}
          views={null}
        >
          {null}
        </WorkbenchBar>
      }
      list={
        <TableData
          slug={slug}
          datasetId={dataset.id}
          datasets={datasets}
          models={models}
          selected={selected}
          onSelect={choose}
          canEdit={false}
          onClose={() => setListed(false)}
        />
      }
      listed={listed}
      onList={() => setListed(true)}
      listName={data("label")}
      covered={false}
      strip={
        <Strip
          whole={isLooking}
          label={
            isLooking
              ? table("looking.looking")
              : column === null
                ? table("aboutTable")
                : (column.label ?? column.name)
          }
        >
          {strip()}
        </Strip>
      }
      side={null}
    >
      <div className="flex min-w-0 flex-col max-lg:flex-1 lg:h-full">
        <div className="flex shrink-0 flex-col gap-2 overflow-y-auto border-b p-3 empty:hidden lg:max-h-2/5">
          {problem === null ? null : problem.kind === "confirm" ? (
            <ReadConfirmNotice
              ask={problem.ask}
              onCancel={() => {
                setProblem(null);
                if (read === null) setUnread("costs");
              }}
              onConfirm={() =>
                void bring({ confirmRead: { bytesRead: problem.ask.estimatedBytesRead } })
              }
            />
          ) : (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-theme border border-danger px-3 py-2 text-body text-danger"
            >
              <div className="flex min-h-8 min-w-0 flex-1 flex-col justify-center gap-1">
                <span>
                  {problem.kind === "values"
                    ? t(`notices.${problem.key}`, { names: problem.names })
                    : t(`errors.${errorKey(problem.failure)}`)}
                </span>
                {problem.kind === "failed" && problem.failure.run ? (
                  <RunFailureList run={problem.failure.run} />
                ) : null}
              </div>
              <button
                type="button"
                aria-label={table("dismiss")}
                title={table("dismiss")}
                className={iconButtonClass("ghost", "small")}
                onClick={() => setProblem(null)}
              >
                <X aria-hidden className="size-4" />
              </button>
            </div>
          )}
          <LooksProblem looks={looks} />
          {dataset.schemaChange ? (
            <SchemaChangeNotice change={dataset.schemaChange} affected={[]} canEdit={false} />
          ) : null}
          <StaleNotice last={answer} />
        </div>
        {parameters.length === 0 ? null : (
          <form
            className="flex shrink-0 flex-wrap items-end gap-3 border-b px-3 py-2"
            onSubmit={(event) => {
              event.preventDefault();
              void bring();
            }}
          >
            <RunParameters parameters={parameters} inputs={inputs} onChange={setInputs} />
            <button type="submit" disabled={reading} className={buttonSecondary}>
              {table("readWith")}
            </button>
          </form>
        )}
        <div className="relative min-h-0 flex-1 max-lg:min-h-[70dvh]">
          {answer !== null && looks.base !== null ? (
            <div className={`absolute inset-0 ${reading || looks.seeking ? "opacity-50" : ""}`}>
              <ResultsGrid
                table={looks.base}
                shown={shown}
                sample={answer}
                looks={looks}
                environment={environment}
                selected={selected}
                onSelect={choose}
              />
            </div>
          ) : reading ? (
            <ReadingRows label={table("reading")} />
          ) : unread === null ? null : (
            <NoRows
              text={table(`unread.${unread}`)}
              {...(unread === "values"
                ? {}
                : { action: { name: table("readRows"), act: () => void bring() } })}
            />
          )}
        </div>
      </div>
    </Workbench>
  );
}

/** A column: what it is called, what it is for and how it is seen. */
function SeenColumn({ column, example }: { column: DatasetColumn; example: string | null }) {
  const t = useTranslations("datasets.table");
  const formats = useTranslations("datasets.columns.formats");
  return (
    <StripLine>
      <div className="flex shrink-0 items-center gap-2">
        <DataGlyph
          type={column.type}
          calculated={column.formula !== undefined}
          className="size-4 text-primary"
        />
        <span className="max-w-60 truncate font-strong">{column.label ?? column.name}</span>
        {column.label === null || column.label === column.name ? null : (
          <span className="max-w-40 truncate font-mono text-caption text-muted-foreground">
            {column.name}
          </span>
        )}
      </div>
      <StripPart name={t("isFor")}>
        <span>{t(`roles.${column.role}`)}</span>
      </StripPart>
      <StripPart name={t("looks")}>
        <span className="max-w-60 truncate">{example ?? formats(column.format ?? "auto")}</span>
      </StripPart>
    </StripLine>
  );
}
