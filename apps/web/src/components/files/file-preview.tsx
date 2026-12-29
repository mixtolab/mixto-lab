"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { describedBy, Field, inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import {
  type FormField,
  type FormValues,
  groupFields,
  initialValues,
  toConfig,
} from "@/lib/connector-form";
import type { LoadEvent } from "@/lib/file-api";
import { type FileProblem, fileProblemOf, runLoad, sendJson } from "@/lib/file-upload";
import { useAppFormat } from "@/lib/use-format";
import { OptionField, PreviewTables, TableClashActions } from "./preview-parts";
import { ProblemText } from "./problem-text";
import { ProgressBar } from "./progress-bar";

/** What is known of an already uploaded file. */
export interface StoredFile {
  id: string;
  fileName: string;
  size: number;
}

/** What a file that already fed a table is loaded again with. */
export interface PreviousLoad {
  /**
   * The table that is loaded again: if the name does not change, the load says it replaces that
   * one.
   */
  id: string;
  table: string;
  options: Record<string, string | number | boolean>;
  typeOverrides: Record<string, string>;
}

interface PreviewData {
  suggestedTable: string;
  columns: { name: string; type: string }[];
  rows: unknown[][];
}

type Loading =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "loading"; phase: "analyzing" | "loading"; percent: number | null; rows: number };

function isPreview(body: unknown): body is {
  suggestedTable: string;
  columns: { name: string; type: string }[];
  rows: unknown[][];
} {
  if (typeof body !== "object" || body === null) return false;
  const value = body as Record<string, unknown>;
  return (
    typeof value.suggestedTable === "string" &&
    Array.isArray(value.columns) &&
    Array.isArray(value.rows)
  );
}

/**
 * The preview of an uploaded file and the load: with the options the connector manifest says, the
 * columns with the inferred type (which the person can change) and the first rows. On loading, it
 * shows the real progress. It does not know which connector the file is from.
 */
export function FilePreview({
  base,
  file,
  fields,
  maxRows,
  maxBytes,
  initial,
  onLoaded,
  onClose,
  onDiscard,
}: {
  /** `/api/w/<workspace>/connections/<id>/files` */
  base: string;
  file: StoredFile;
  fields: FormField[];
  maxRows: number;
  maxBytes: number;
  initial?: PreviousLoad;
  onLoaded: (info: { table: string; rows: number }) => void;
  onClose: () => void;
  onDiscard: () => void;
}) {
  const t = useTranslations("files.preview");
  const tLoad = useTranslations("files.load");
  const format = useAppFormat();
  const root = `${base}/${encodeURIComponent(file.id)}`;

  const [values, setValues] = useState<FormValues>(() => initialValues(fields, initial?.options));
  const [table, setTable] = useState(initial?.table ?? "");
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [types, setTypes] = useState<Record<string, string>>({});
  const [chosen, setChosen] = useState<Record<string, string>>(initial?.typeOverrides ?? {});
  const [state, setState] = useState<Loading>({ kind: "reading" });
  const [problem, setProblem] = useState<FileProblem | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const nameInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const context = useMemo(
    () => ({ maxRows, maxBytes, formatSize: (bytes: number) => format.bytes(bytes) }),
    [maxRows, maxBytes, format],
  );

  const fetchPreview = useCallback(
    async (current: FormValues) => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      setState({ kind: "reading" });
      setProblem(null);
      const result = await sendJson(
        `${root}/preview`,
        "POST",
        { options: toConfig(fields, current) },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!result.ok || !isPreview(result.body)) {
        setPreview(null);
        setProblem(
          result.ok ? { key: "unexpected", values: {} } : fileProblemOf(result.body, context),
        );
        setState({ kind: "idle" });
        return;
      }
      const data = result.body;
      setPreview({ suggestedTable: data.suggestedTable, columns: data.columns, rows: data.rows });
      const inferred: Record<string, string> = {};
      for (const column of data.columns) inferred[column.name] = column.type;
      setTypes(inferred);
      setTable((current) => (current === "" ? data.suggestedTable : current));
      setState({ kind: "idle" });
    },
    [root, fields, context],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: the initial preview is requested once.
  useEffect(() => {
    void fetchPreview(values);
  }, [fetchPreview]);

  const setValue = (key: string, value: string | boolean) =>
    setValues((current) => ({ ...current, [key]: value }));

  const typeOf = (name: string): string => chosen[name] ?? types[name] ?? "text";

  /**
   * Loads the table. Without `replaces` it is a new table: if the name is already of a loaded
   * table, the server does not replace it and says so (`table_exists`). Replacing is asked with the
   * table id: that of the one opened with "Load again" while it keeps its name, or the one the
   * person confirms on clashing.
   */
  const load = async (
    replaces: string | undefined = initial !== undefined && table === initial.table
      ? initial.id
      : undefined,
  ) => {
    if (!preview) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setProblem(null);
    setCancelled(false);
    setState({ kind: "loading", phase: "analyzing", percent: 0, rows: 0 });
    const onEvent = (event: LoadEvent) => {
      if (event.type !== "progress") return;
      setState({
        kind: "loading",
        phase: event.phase,
        percent: event.total > 0 ? (event.bytes / event.total) * 100 : null,
        rows: event.rows,
      });
    };
    const overrides: Record<string, string> = {};
    for (const column of preview.columns) overrides[column.name] = typeOf(column.name);
    const result = await runLoad({
      url: `${root}/load`,
      body: {
        table,
        options: toConfig(fields, values),
        typeOverrides: overrides,
        ...(replaces === undefined ? {} : { replaces }),
      },
      signal: controller.signal,
      onEvent,
      context,
    });
    if (abort.current !== controller) return;
    if (result.ok) {
      const rows =
        typeof result.table === "object" && result.table !== null
          ? Number((result.table as { rowCount?: unknown }).rowCount ?? 0)
          : 0;
      onLoaded({ table, rows });
      return;
    }
    setState({ kind: "idle" });
    // Cutting the load is not a failure: the previous table, if there was one, stays as it was.
    setCancelled(result.aborted);
    setProblem(result.aborted ? null : result.problem);
  };

  const busy = state.kind !== "idle";
  const { main, advanced } = groupFields(fields, values);
  // The table name did not serve: the field is marked, also for a screen reader.
  const tableError =
    problem?.key === "invalid_table_name" || problem?.key === "reserved_table_name"
      ? "invalid"
      : undefined;

  const renderField = (field: FormField) => (
    <OptionField
      key={field.key}
      field={field}
      value={values[field.key]}
      disabled={busy}
      onChange={(value) => setValue(field.key, value)}
    />
  );

  return (
    <section
      data-testid="file-preview"
      aria-labelledby="file-preview-title"
      className="flex min-w-0 flex-col gap-5 rounded-theme border bg-surface p-4 text-surface-foreground"
    >
      <header className="flex flex-col gap-1">
        <h3 id="file-preview-title" className="break-words font-emphasis">
          {t("title", { name: file.fileName })}
        </h3>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
      </header>

      <Field id="file-table-name" label={t("tableName")} hint={t("tableHint")} error={tableError}>
        <input
          id="file-table-name"
          data-testid="table-name"
          ref={nameInput}
          value={table}
          disabled={busy}
          onChange={(e) => {
            setTable(e.target.value);
            // The clash was with the previous name.
            if (problem?.key === "table_exists") setProblem(null);
          }}
          autoComplete="off"
          spellCheck={false}
          maxLength={63}
          className={`${inputClass} font-mono`}
          {...describedBy("file-table-name", tableError, t("tableHint"))}
        />
      </Field>

      <fieldset className="flex min-w-0 flex-col gap-4" disabled={busy}>
        <legend className="mb-2 text-body font-emphasis">{t("options")}</legend>
        {main.map(renderField)}
        {advanced.length > 0 ? (
          <details className="rounded-theme border p-3">
            <summary className="cursor-pointer text-body font-emphasis">{t("advanced")}</summary>
            <div className="mt-3 flex flex-col gap-4">{advanced.map(renderField)}</div>
          </details>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => void fetchPreview(values)}
          className={`${buttonSecondary} self-start`}
        >
          {t("refresh")}
        </button>
      </fieldset>

      {state.kind === "reading" ? (
        <div className="flex flex-col gap-2" role="status">
          <p className="text-body text-muted-foreground">{t("reading")}</p>
          <ProgressBar percent={null} label={t("reading")} />
        </div>
      ) : null}

      {preview ? (
        <PreviewTables
          columns={preview.columns}
          rows={preview.rows}
          typeOf={typeOf}
          disabled={busy}
          onChoose={(name, type) => setChosen((current) => ({ ...current, [name]: type }))}
          noRowsText={t("noRows")}
        />
      ) : null}

      {state.kind === "loading" ? (
        <div
          className="flex flex-col gap-2"
          role="status"
          data-testid="load-progress"
          data-phase={state.phase}
        >
          <p className="text-body">
            {tLoad(state.phase)}
            {state.percent !== null ? ` · ${format.percent(state.percent / 100, 0)}` : null}
            {state.phase === "loading" ? ` · ${tLoad("rows", { count: state.rows })}` : null}
          </p>
          <ProgressBar
            percent={state.percent}
            label={tLoad(state.phase)}
            testId="load-progressbar"
          />
        </div>
      ) : null}

      {problem ? <ProblemText problem={problem} /> : null}
      {problem?.key === "table_exists" ? (
        <TableClashActions
          replaceText={t("replace")}
          renameText={t("rename")}
          disabled={busy}
          onReplace={problem.tableId === undefined ? null : () => void load(problem.tableId)}
          onRename={() => {
            setProblem(null);
            nameInput.current?.focus();
            nameInput.current?.select();
          }}
        />
      ) : null}
      {cancelled ? (
        <p role="status" data-testid="load-cancelled" className="text-body text-muted-foreground">
          {tLoad("cancelled")}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          data-testid="load-button"
          disabled={busy || preview === null || table.trim() === ""}
          onClick={() => void load()}
          className={buttonPrimary}
        >
          {t("load")}
        </button>
        {state.kind === "loading" ? (
          <button type="button" onClick={() => abort.current?.abort()} className={buttonSecondary}>
            {tLoad("cancel")}
          </button>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={onClose} className={buttonSecondary}>
              {t("close")}
            </button>
            {initial === undefined ? (
              <button type="button" disabled={busy} onClick={onDiscard} className={buttonSecondary}>
                {t("discard")}
              </button>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
