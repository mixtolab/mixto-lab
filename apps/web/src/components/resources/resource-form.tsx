"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { OptionField, PreviewTables, TableClashActions } from "@/components/files/preview-parts";
import { ProgressBar } from "@/components/files/progress-bar";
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
import { type FileProblem, runLoad, sendJson } from "@/lib/file-upload";
import { RESOURCE_PROBLEMS, resourceProblemOf } from "@/lib/resource-api";
import { ResourceProblem } from "./resource-problem";

/** What a table that already came out of a resource is loaded again with. */
export interface PreviousResource {
  /** The table that is loaded again: the load says that it is the one it replaces. */
  id: string;
  table: string;
  options: Record<string, string | number | boolean>;
  typeOverrides: Record<string, string>;
}

interface PreviewData {
  columns: { name: string; type: string }[];
  rows: unknown[][];
}

type Working = { kind: "idle" } | { kind: "reading" } | { kind: "loading"; rows: number };

function isPreview(body: unknown): body is PreviewData {
  if (typeof body !== "object" || body === null) return false;
  const value = body as Record<string, unknown>;
  return Array.isArray(value.columns) && Array.isArray(value.rows);
}

/**
 * The form to load a resource: the options the connector manifest says, the table name, how it
 * would be read (columns with their type, which the person can change, and the first rows) and the
 * load, with its progress. It does not know which connector the resource is from.
 */
export function ResourceForm({
  base,
  fields,
  maxRows,
  initial,
  onLoaded,
  onClose,
}: {
  /** `/api/w/<workspace>/connections/<id>/resources` */
  base: string;
  fields: FormField[];
  maxRows: number;
  initial?: PreviousResource;
  onLoaded: (info: { table: string; rows: number }) => void;
  onClose: () => void;
}) {
  const t = useTranslations("resources.form");
  const tLoad = useTranslations("resources.load");
  const [values, setValues] = useState<FormValues>(() => initialValues(fields, initial?.options));
  const [table, setTable] = useState(initial?.table ?? "");
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [types, setTypes] = useState<Record<string, string>>({});
  const [chosen, setChosen] = useState<Record<string, string>>(initial?.typeOverrides ?? {});
  const [state, setState] = useState<Working>({ kind: "idle" });
  const [problem, setProblem] = useState<FileProblem | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [stale, setStale] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const nameInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const setValue = (key: string, value: string | boolean) => {
    setValues((current) => ({ ...current, [key]: value }));
    // What was seen is no longer what would be loaded with these options.
    if (preview !== null) setStale(true);
    setPreview(null);
  };

  const typeOf = (name: string): string => chosen[name] ?? types[name] ?? "text";

  const fetchPreview = async () => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setState({ kind: "reading" });
    setProblem(null);
    setStale(false);
    const result = await sendJson(
      `${base}/preview`,
      "POST",
      { options: toConfig(fields, values) },
      controller.signal,
    );
    if (controller.signal.aborted) return;
    if (!result.ok || !isPreview(result.body)) {
      setPreview(null);
      setProblem(
        result.ok ? { key: "unexpected", values: {} } : resourceProblemOf(result.body, { maxRows }),
      );
      setState({ kind: "idle" });
      return;
    }
    setPreview({ columns: result.body.columns, rows: result.body.rows });
    const inferred: Record<string, string> = {};
    for (const column of result.body.columns) inferred[column.name] = column.type;
    setTypes(inferred);
    setState({ kind: "idle" });
  };

  /**
   * Loads the table. Without `replaces` it is a new table: if the name is already of a loaded
   * table, the server does not replace it and says so (`table_exists`). Replacing is asked with the
   * table id: that of the one opened with "Cambiar y cargar de nuevo", or the one the person
   * confirms on clashing.
   */
  const load = async (replaces: string | undefined = initial?.id) => {
    if (!preview) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setProblem(null);
    setCancelled(false);
    setState({ kind: "loading", rows: 0 });
    const onEvent = (event: LoadEvent) => {
      if (event.type === "progress") setState({ kind: "loading", rows: event.rows });
    };
    const overrides: Record<string, string> = {};
    for (const column of preview.columns) overrides[column.name] = typeOf(column.name);
    const result = await runLoad({
      url: `${base}/load`,
      body: {
        table,
        options: toConfig(fields, values),
        typeOverrides: overrides,
        ...(replaces === undefined ? {} : { replaces }),
      },
      signal: controller.signal,
      onEvent,
      context: { maxRows },
      problems: RESOURCE_PROBLEMS,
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
      data-testid="resource-form"
      aria-labelledby="resource-form-title"
      className="flex min-w-0 flex-col gap-5 rounded-theme border bg-surface p-4 text-surface-foreground"
    >
      <header className="flex flex-col gap-1">
        <h3 id="resource-form-title" className="break-words font-emphasis">
          {initial ? t("titleChange", { table: initial.table }) : t("title")}
        </h3>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
      </header>

      <Field
        id="resource-table-name"
        label={t("tableName")}
        hint={t("tableHint")}
        error={tableError}
      >
        <input
          id="resource-table-name"
          data-testid="table-name"
          ref={nameInput}
          value={table}
          // Renaming a table that already exists would be loading another: the name stays.
          disabled={busy || initial !== undefined}
          onChange={(e) => {
            setTable(e.target.value);
            // The clash was with the previous name.
            if (problem?.key === "table_exists") setProblem(null);
          }}
          autoComplete="off"
          spellCheck={false}
          maxLength={63}
          className={`${inputClass} font-mono`}
          {...describedBy("resource-table-name", tableError, t("tableHint"))}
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
          data-testid="preview-button"
          disabled={busy}
          onClick={() => void fetchPreview()}
          className={`${buttonSecondary} self-start`}
        >
          {t("preview")}
        </button>
      </fieldset>

      {state.kind === "reading" ? (
        <div className="flex flex-col gap-2" role="status">
          <p className="text-body text-muted-foreground">{t("reading")}</p>
          <ProgressBar percent={null} label={t("reading")} />
        </div>
      ) : null}

      {stale ? (
        <p role="status" data-testid="preview-stale" className="text-body text-muted-foreground">
          {t("stale")}
        </p>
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
        <div className="flex flex-col gap-2" role="status" data-testid="load-progress">
          <p className="text-body">
            {tLoad("loading")} · {tLoad("rows", { count: state.rows })}
          </p>
          <ProgressBar percent={null} label={tLoad("loading")} testId="load-progressbar" />
        </div>
      ) : null}

      {problem ? <ResourceProblem problem={problem} /> : null}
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
          <button type="button" disabled={busy} onClick={onClose} className={buttonSecondary}>
            {t("close")}
          </button>
        )}
      </div>
    </section>
  );
}
