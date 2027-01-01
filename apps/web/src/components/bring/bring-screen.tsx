"use client";

/**
 * Bringing a table to work with it (ADR 0391): where it comes from at the left, its rows in the
 * middle and, over them, what it is called and with which one it joins. It is the same screen from
 * the page and from the place for data. Nothing stays until the person brings it.
 */
import type { DatasetColumn } from "@mixto/core";
import { plainColumn } from "@mixto/core";
import { Boxes, FileCog, Plus, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { type DragEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { useCatalogProblem } from "@/components/connections/use-catalog-problem";
import { ReadConfirmNotice } from "@/components/datasets/estimate-notice";
import { LooksLine, LooksProblem } from "@/components/datasets/looks-line";
import { ResultsGrid, type TableEnvironment } from "@/components/datasets/results-grid";
import { NoRows, ReadingRows } from "@/components/datasets/rows-states";
import { FilePreview } from "@/components/files/file-preview";
import { ProblemText } from "@/components/files/problem-text";
import { ProgressBar } from "@/components/files/progress-bar";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import { DataGlyph } from "@/components/workbench/data-glyph";
import { Segmented } from "@/components/workbench/segmented";
import { Strip, StripLine, StripPart, stripChip } from "@/components/workbench/strip";
import { Workbench, WorkbenchBar } from "@/components/workbench/workbench";
import { callApi } from "@/lib/api-client";
import type { BringSource, SeenTable } from "@/lib/bring/api";
import type { BringStart } from "@/lib/bring/client";
import { catalogRefreshUrl } from "@/lib/catalog-client";
import { type ErrorKey, errorKey } from "@/lib/dataset-client";
import { useAppFormat } from "@/lib/use-format";
import { FileReading } from "./file-reading";
import { JoinChoice } from "./join-choice";
import { SourceTree } from "./source-tree";
import { type Bring, type OnBrought, useBring } from "./use-bring";
import { type BringFiles, useBringFile } from "./use-bring-file";

/** Why it could not be brought, when what the rest of the app says of it is not enough. */
const OWN_REASONS = [
  "already_joined",
  "needs_saved_copy",
  "no_columns",
  "no_such_resource",
  "not_joinable",
  "too_many_columns",
  "invalid_model",
  "saved_not_possible",
] as const;
type OwnReason = (typeof OWN_REASONS)[number];
const isOwnReason = (reason: string | null): reason is OwnReason =>
  (OWN_REASONS as readonly (string | null)[]).includes(reason);

/** A field that is part of the line, as wide as what is written in it. */
const nameInput = `${stripChip} min-w-28 max-w-52 [field-sizing:content] hover:bg-surface focus-visible:border-primary`;

export function BringScreen({
  slug,
  files,
  canConnect,
  environment,
  start,
  modelId,
  back,
  backLabel,
  apart,
  onSql,
  onBrought,
}: {
  slug: string;
  /** `null`: whoever brings cannot upload files, or nothing here takes them. */
  files: BringFiles | null;
  canConnect: boolean;
  environment: TableEnvironment;
  start: BringStart | null;
  /** The model that is being worked with: joining looks at its tables first. */
  modelId: string | null;
  back: string | (() => void);
  backLabel: string;
  /** There is something behind that must not be lost: other screens open in another tab. */
  apart: boolean;
  /** Writing the query by hand, over that source. */
  onSql: (connectionId: string | null) => void;
  /** It is here. What comes next is of whoever opened this. */
  onBrought: OnBrought;
}) {
  const t = useTranslations("bring");
  const looking = useTranslations("datasets.table.looking");
  const format = useAppFormat();
  const bring = useBring({ slug, start, modelId, onBrought });
  const explain = useCatalogProblem();
  const [listed, setListed] = useState(start === null);
  const [readingAs, setReadingAs] = useState(false);
  const file = useBringFile({
    slug,
    files,
    sources: bring.sources ?? [],
    connectionName: t("filesPlace"),
    formatSize: (bytes) => format.bytes(bytes),
    onTable: (table) => {
      bring.choose(table);
      bring.again();
      setListed(false);
    },
  });
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const upload = files === null ? null : () => input.current?.click();
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    setListed(false);
    void file.take([...event.dataTransfer.files]);
  };
  const { table, seen, here } = bring;
  const columns = seen.value?.columns;
  const shown = useMemo<readonly DatasetColumn[]>(
    () => (columns ?? []).map(({ name, type }) => plainColumn(name, type)),
    [columns],
  );
  const source =
    table !== null && "connectionId" in table
      ? bring.sources?.find((one) => one.id === table.connectionId)
      : undefined;
  const busyFile = file.stage.kind !== "idle";
  const fromFile = source?.adds === "upload" && files !== null && !busyFile;
  return (
    <>
      {files === null ? null : (
        <input
          ref={input}
          type="file"
          multiple
          tabIndex={-1}
          accept={files.extensions.map((one) => `.${one}`).join(",")}
          aria-label={t("file")}
          className="sr-only"
          onChange={(event) => {
            const given = [...(event.target.files ?? [])];
            event.target.value = "";
            setListed(false);
            void file.take(given);
          }}
        />
      )}
      <Workbench
        dropping={
          files === null
            ? {}
            : {
                onDragOver: (event) => {
                  if (!event.dataTransfer.types.includes("Files")) return;
                  event.preventDefault();
                  setDragging(true);
                },
                onDragLeave: (event) => {
                  if (event.relatedTarget === null) setDragging(false);
                },
                onDrop: drop,
              }
        }
        bar={
          <WorkbenchBar
            back={back}
            backLabel={backLabel}
            title={<h1 className="min-w-0 truncate text-body-large font-strong">{t("title")}</h1>}
            state={busyFile ? null : <Size seen={seen.value} />}
            tools={null}
            views={
              <Segmented
                label={t("views")}
                options={[
                  { value: "rows", label: t("rows") },
                  { value: "sql", label: t("sql") },
                ]}
                value="rows"
                onChange={(next) => {
                  if (next === "sql") onSql(source?.id ?? bring.openSource);
                }}
              />
            }
          >
            {fromFile ? (
              <button
                type="button"
                aria-pressed={readingAs}
                className={buttonSecondary}
                onClick={() => setReadingAs((open) => !open)}
              >
                <FileCog aria-hidden className="size-4" />
                {t("howRead")}
              </button>
            ) : null}
          </WorkbenchBar>
        }
        list={
          <SourceTree
            slug={slug}
            bring={bring}
            onUpload={upload}
            canConnect={canConnect}
            apart={apart}
            onRead={async (one: BringSource) => {
              const answer = await callApi(catalogRefreshUrl(slug, one.id), { method: "POST" });
              if (answer.ok) bring.again();
              return answer.ok || answer.aborted ? null : explain(answer.problem);
            }}
            onClose={() => setListed(false)}
          />
        }
        listed={listed}
        onList={() => setListed(true)}
        listName={t("from")}
        covered={readingAs}
        flush
        strip={
          table === null || busyFile ? null : bring.looks.chosen.length > 0 ? (
            <Strip whole label={looking("looking")}>
              <LooksLine looks={bring.looks} shown={shown} environment={environment} />
              <Leave bring={bring} />
            </Strip>
          ) : (
            <Strip whole label={t("lineOf", { name: bring.name })}>
              <StripLine>
                <StripPart name={t("called")}>
                  {here === null ? (
                    <input
                      value={bring.name}
                      aria-label={t("calledLabel")}
                      maxLength={120}
                      className={nameInput}
                      onChange={(event) => bring.rename(event.target.value)}
                    />
                  ) : (
                    <span className="text-support font-emphasis">{bring.name}</span>
                  )}
                </StripPart>
                {bring.joins.value?.others.length === 0 ? null : (
                  <StripPart name={t("joins")}>
                    <JoinChoice bring={bring} modelId={modelId} />
                  </StripPart>
                )}
                {bring.join === null ? null : (
                  <StripPart name={t("place")}>
                    {bring.join.into.kind === "model" ? (
                      <span className="flex items-center gap-1.5 text-support">
                        <Boxes aria-hidden className="size-4 text-muted-foreground" />
                        <span title={bring.join.into.name} className="max-w-44 truncate">
                          {bring.join.into.name}
                        </span>
                      </span>
                    ) : (
                      <input
                        value={bring.modelName ?? ""}
                        aria-label={t("modelLabel")}
                        maxLength={120}
                        className={nameInput}
                        onChange={(event) => bring.renameModel(event.target.value)}
                      />
                    )}
                  </StripPart>
                )}
              </StripLine>
              <Leave bring={bring} />
            </Strip>
          )
        }
        side={
          readingAs && fromFile && source !== undefined && table !== null && "path" in table ? (
            <FileReading
              key={`${source.id} ${table.path.join(".")}`}
              slug={slug}
              connectionId={source.id}
              table={table.path.at(-1) ?? ""}
              files={files}
              onLoaded={(name) => {
                setReadingAs(false);
                bring.choose({ connectionId: source.id, path: [name] });
                bring.again();
                bring.readAgain();
              }}
              onClose={() => setReadingAs(false)}
            />
          ) : null
        }
      >
        <div className="relative flex min-h-60 flex-col max-lg:h-[calc(100dvh-14rem)] lg:h-full">
          <Said bring={bring} />
          <div className="shrink-0 border-b p-3 empty:hidden">
            <LooksProblem looks={bring.looks} />
          </div>
          <div className="relative min-h-0 flex-1">
            {file.stage.kind !== "idle" ? (
              <FileStage slug={slug} file={file} files={files} />
            ) : table === null ? (
              <Start
                none={bring.sources?.length === 0}
                files={files}
                canConnect={canConnect}
                onUpload={upload}
              />
            ) : (
              <Rows bring={bring} shown={shown} environment={environment} />
            )}
          </div>
          {dragging ? (
            <div className="pointer-events-none absolute inset-2 layer-overlay flex items-center justify-center rounded-theme-large bg-background/90 outline-2 outline-primary outline-dashed text-body-large font-strong text-primary">
              {t("drop")}
            </div>
          ) : null}
        </div>
      </Workbench>
    </>
  );
}

/** How many rows are seen, and of how many. */
function Size({ seen }: { seen: SeenTable | null }) {
  const t = useTranslations("bring");
  const format = useAppFormat();
  if (seen === null) return null;
  const { rows, count, more } = seen;
  const written = (many: number) => ({ written: format.number(many), rows: many });
  if (rows === null) return count === null ? null : t("rowCount", written(count));
  if (!more) return t("rowCount", written(rows.length));
  return count === null || count <= rows.length
    ? t("firstRows", written(rows.length))
    : t("firstOf", { ...written(rows.length), all: format.number(count) });
}

/** What leaves the table here. */
function Leave({ bring }: { bring: Bring }) {
  const t = useTranslations("bring");
  const { here, join, busy, seen, looks } = bring;
  // Looking at some of its rows does not choose what is brought.
  const bringing = looks.chosen.length > 0 ? "bringWhole" : "bring";
  if (here !== null && join === null) {
    return (
      <button type="button" className={`shrink-0 ${buttonSecondary}`} onClick={bring.open}>
        {t("open")}
      </button>
    );
  }
  const ready = seen.value !== null && bring.name.trim() !== "";
  return (
    <button
      type="button"
      disabled={!ready || busy !== null}
      className={`shrink-0 ${buttonPrimary}`}
      onClick={() => void bring.bring()}
    >
      {busy === null ? <Plus aria-hidden className="size-4" /> : null}
      {t(busy ?? (here === null ? bringing : "join"))}
    </button>
  );
}

/** What there is to know before bringing it, and why it could not be. */
function Said({ bring }: { bring: Bring }) {
  const t = useTranslations("bring");
  const own = useTranslations("bring.errors");
  const errors = useTranslations("datasets.errors");
  const format = useAppFormat();
  const { failure, join } = bring;
  const line = "shrink-0 border-b px-4 py-2.5 text-body";
  if (failure !== null) {
    const { of, left } = failure;
    const why = isOwnReason(of.reason) ? own(of.reason) : errors(errorKey(of) as ErrorKey);
    return (
      <p role="alert" className={`${line} text-danger`}>
        {left === null ? why : t("leftAlone", { name: left, why })}
      </p>
    );
  }
  if (join === null || join.copies.length === 0) return null;
  return (
    <p className={`${line} text-muted-foreground`}>
      {t("copies", {
        count: join.copies.length,
        names: format.list(
          // The one that is not here yet goes by the name it is being given.
          join.copies.map((one) => (one.datasetId === null ? bring.name : one.name)),
        ),
      })}
    </p>
  );
}

function Rows({
  bring,
  shown,
  environment,
}: {
  bring: Bring;
  shown: readonly DatasetColumn[];
  environment: TableEnvironment;
}) {
  const t = useTranslations("bring");
  const own = useTranslations("bring.errors");
  const errors = useTranslations("datasets.errors");
  const { seen, join, looks } = bring;
  const { value, failure } = seen;
  if (failure !== null) {
    if (failure.confirm !== undefined) {
      const ask = failure.confirm;
      return (
        <div className="p-4">
          <ReadConfirmNotice
            ask={ask}
            onConfirm={() => bring.readNow({ bytesRead: ask.estimatedBytesRead })}
            onCancel={bring.readAgain}
          />
        </div>
      );
    }
    const { run } = failure;
    return (
      <NoRows
        text={
          <>
            {isOwnReason(failure.reason) ? own(failure.reason) : errors(errorKey(failure))}
            {run?.sourceMessage ? (
              <span className="mt-2 block break-words font-mono text-caption">
                {run.sourceMessage}
              </span>
            ) : null}
          </>
        }
        action={{ name: t("retry"), act: bring.readAgain }}
      />
    );
  }
  if (value === null) return <ReadingRows label={t("readingRows")} />;
  if (value.rows === null) {
    return (
      <div className="flex h-full flex-col items-start gap-4 overflow-y-auto p-4 text-body">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-muted-foreground">{t("charges")}</p>
          <button type="button" className={buttonSecondary} onClick={() => bring.readNow()}>
            {t("seeRows")}
          </button>
        </div>
        <ul className="grid w-full grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-x-4">
          {value.columns.map((column) => (
            <li key={column.name} className="flex h-8 min-w-0 items-center gap-2 border-b">
              <DataGlyph type={column.type} note={null} className="text-muted-foreground" />
              <span className="truncate">{column.name}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className={`h-full ${looks.seeking ? "opacity-50" : ""}`}>
      <ResultsGrid
        columns={looks.base?.columns ?? value.columns}
        shown={shown}
        rows={looks.base?.rows ?? value.rows}
        sample={value.rows}
        environment={environment}
        selected={join?.own.name ?? null}
        looks={looks}
      />
    </div>
  );
}

/** Nothing is chosen yet. */
function Start({
  none,
  files,
  canConnect,
  onUpload,
}: {
  none: boolean;
  files: BringFiles | null;
  canConnect: boolean;
  onUpload: (() => void) | null;
}) {
  const t = useTranslations("bring");
  const upload = useTranslations("files.upload");
  const format = useAppFormat();
  const ask = files === null && !canConnect;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      <p className="text-body-large font-strong">
        {t(none ? (ask ? "startAsk" : "startNone") : "startChoose")}
      </p>
      {/* With sources at hand, uploading is at the foot of the list: here it is only dropped. */}
      {files === null || onUpload === null || !none ? null : (
        <button type="button" className={buttonPrimary} onClick={onUpload}>
          <Upload aria-hidden className="size-4" />
          {t("upload")}
        </button>
      )}
      {files === null ? null : (
        <p className="max-w-md text-caption text-muted-foreground">
          {t("startDrop")}{" "}
          {upload("accepted", {
            extensions: files.extensions.map((one) => `.${one}`).join(", "),
            size: format.bytes(files.maxBytes),
          })}
        </p>
      )}
    </div>
  );
}

/** What is happening with a file, or what it asks. */
function FileStage({
  slug,
  file: { stage, settle, stop, wasLoaded, discard },
  files,
}: {
  slug: string;
  file: ReturnType<typeof useBringFile>;
  files: BringFiles | null;
}) {
  const t = useTranslations("bring");
  const middle = (children: ReactNode) => (
    <div className="mx-auto flex h-full w-full max-w-md flex-col justify-center gap-3 p-6 text-body">
      {children}
    </div>
  );
  if (stage.kind === "working") {
    const label = t(stage.doing, { name: stage.name });
    return middle(
      <div role="status" className="flex flex-col gap-3">
        <p className="break-words font-emphasis">{label}</p>
        <ProgressBar percent={stage.percent} label={label} />
        <button type="button" className={`self-start ${buttonSecondary}`} onClick={stop}>
          {t("cancel")}
        </button>
      </div>,
    );
  }
  if (stage.kind === "taken") {
    return middle(
      <div role="alert" className="flex flex-col gap-3">
        <p className="font-emphasis">{t("taken", { name: stage.table })}</p>
        <div className="flex flex-wrap gap-2">
          {stage.tableId === null ? null : (
            <button
              type="button"
              className={buttonSecondary}
              onClick={() => void settle("replace")}
            >
              {t("replace")}
            </button>
          )}
          <button type="button" className={buttonSecondary} onClick={() => void settle("apart")}>
            {t("apart")}
          </button>
          <button type="button" className={buttonSecondary} onClick={stop}>
            {t("cancel")}
          </button>
        </div>
      </div>,
    );
  }
  if (stage.kind === "unread" && files !== null) {
    const { file, connectionId } = stage.uploaded;
    return (
      <div className="flex h-full flex-col gap-3 overflow-y-auto p-4">
        <ProblemText problem={stage.problem} />
        <FilePreview
          base={`/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}/files`}
          file={file}
          fields={files.fields}
          maxRows={files.maxRows}
          maxBytes={files.maxBytes}
          onLoaded={({ table }) => void wasLoaded(connectionId, table)}
          onClose={stop}
          onDiscard={() => void discard()}
        />
      </div>
    );
  }
  return stage.kind === "failed"
    ? middle(
        <>
          <p className="break-words font-emphasis">{stage.name}</p>
          <ProblemText problem={stage.problem} />
          <button type="button" className={`self-start ${buttonSecondary}`} onClick={stop}>
            {t("back")}
          </button>
        </>,
      )
    : null;
}
