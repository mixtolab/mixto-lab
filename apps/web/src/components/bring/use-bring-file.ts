"use client";

/**
 * A file that is brought (ADR 0391): it is uploaded and loaded in one go, as its connector reads it,
 * and from there on it is one more table to look at. What the person would have to say to a form is
 * only asked when it cannot be known: it has the name of another one, or it could not be read.
 */
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { StoredFile } from "@/components/files/file-preview";
import type { BringSource, Joinable } from "@/lib/bring/api";
import { type FormField, initialValues, toConfig } from "@/lib/connector-form";
import { callJson } from "@/lib/dataset-client";
import { type FileProblem, fileProblemOf, runLoad, sendJson, uploadFile } from "@/lib/file-upload";

/** How this installation takes files; it comes from the connector that reads them. */
export interface BringFiles {
  readonly connectorId: string;
  /** Without the dot. */
  readonly extensions: readonly string[];
  readonly fields: FormField[];
  readonly maxRows: number;
  readonly maxBytes: number;
}

interface Uploaded {
  readonly file: StoredFile;
  readonly connectionId: string;
}

/** How loading one ended. */
type Loaded =
  | { readonly kind: "loaded"; readonly table: string }
  | { readonly kind: "stopped" }
  /** There is another one with its name; without `tableId`, it cannot be replaced from here. */
  | { readonly kind: "taken"; readonly table: string; readonly tableId: string | null }
  | { readonly kind: "unread"; readonly problem: FileProblem };
const STOPPED: Loaded = { kind: "stopped" };
const TAKEN: ReadonlySet<string> = new Set(["table_exists", "table_taken"]);

export type FileStage =
  | { readonly kind: "idle" }
  | {
      readonly kind: "working";
      readonly doing: "uploading" | "loading";
      readonly name: string;
      readonly percent: number | null;
    }
  | (Extract<Loaded, { kind: "taken" | "unread" }> & { readonly uploaded: Uploaded })
  | { readonly kind: "failed"; readonly name: string; readonly problem: FileProblem };

/** Its dates arrive as text: only who it is matters here. */
const madeConnection = z.object({ connection: z.object({ id: z.string() }) });
const previewed = z.object({ suggestedTable: z.string() });

/** With a name of its own beside the one that was taken: it is a name of the store. */
const MAX_TABLE = 63;
const apartName = (table: string, attempt: number): string => {
  const end = `_${attempt}`;
  return `${table.slice(0, MAX_TABLE - end.length)}${end}`;
};

export function useBringFile({
  slug,
  files,
  sources,
  connectionName,
  formatSize,
  onTable,
}: {
  slug: string;
  files: BringFiles | null;
  sources: readonly BringSource[];
  /** What the place of the files is called if there is none yet. */
  connectionName: string;
  formatSize: (bytes: number) => string;
  /** One is loaded. */
  onTable: (table: Joinable) => void;
}) {
  const [stage, setStage] = useState<FileStage>({ kind: "idle" });
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const root = `/api/w/${encodeURIComponent(slug)}/connections`;
  const baseOf = (connectionId: string) => `${root}/${encodeURIComponent(connectionId)}/files`;

  /** The place that was made here: another file may come before the list of sources has it. */
  const madeHere = useRef<string | null>(null);

  /** Where files go: the place there is or, without any, a new one. */
  const place = async (signal: AbortSignal): Promise<string | FileProblem> => {
    const there = sources.find((one) => one.adds === "upload" && one.state !== "partial");
    if (there !== undefined) return there.id;
    if (madeHere.current !== null) return madeHere.current;
    const names = new Set(sources.map((one) => one.name.toLowerCase()));
    let name = connectionName;
    for (let at = 2; names.has(name.toLowerCase()); at += 1) name = `${connectionName} ${at}`;
    const made = await callJson(fetch, root, madeConnection, {
      method: "POST",
      body: { name, connectorId: files?.connectorId ?? "", config: {} },
      signal,
    });
    if (!made.ok)
      return { key: made.code === "forbidden" ? "forbidden" : "unexpected", values: {} };
    madeHere.current = made.value.connection.id;
    return madeHere.current;
  };

  const begin = (): AbortSignal => {
    abort.current?.abort();
    abort.current = new AbortController();
    return abort.current.signal;
  };

  /**
   * Loads it. Without a name, the one its connector suggests. The name of another one is said and
   * not solved: replacing its rows or not is of the person.
   */
  const load = async (
    { file, connectionId }: Uploaded,
    signal: AbortSignal,
    as: { readonly table: string; readonly replaces?: string } | null,
  ): Promise<Loaded> => {
    if (files === null) return STOPPED;
    const own = `${baseOf(connectionId)}/${encodeURIComponent(file.id)}`;
    const options = toConfig(files.fields, initialValues(files.fields));
    const context = { maxRows: files.maxRows, maxBytes: files.maxBytes, formatSize };
    const working = (percent: number | null) =>
      setStage({ kind: "working", doing: "loading", name: file.fileName, percent });
    working(null);
    let table = as?.table ?? "";
    if (as === null) {
      const seen = await sendJson(`${own}/preview`, "POST", { options }, signal);
      if (signal.aborted) return STOPPED;
      const found = previewed.safeParse(seen.body);
      if (!seen.ok || !found.success) {
        return { kind: "unread", problem: fileProblemOf(seen.body, context) };
      }
      table = found.data.suggestedTable;
    }
    const done = await runLoad({
      url: `${own}/load`,
      body: {
        table,
        options,
        typeOverrides: {},
        ...(as?.replaces === undefined ? {} : { replaces: as.replaces }),
      },
      signal,
      context,
      onEvent: (event) => {
        if (event.type !== "progress") return;
        working(event.total > 0 ? (event.bytes / event.total) * 100 : null);
      },
    });
    if (signal.aborted) return STOPPED;
    if (done.ok) return { kind: "loaded", table };
    const { problem } = done;
    return TAKEN.has(problem.key)
      ? { kind: "taken", table, tableId: problem.tableId ?? null }
      : { kind: "unread", problem };
  };

  /** The ones still to be uploaded, and the first one that was loaded: it is the one looked at. */
  const rest = useRef<File[]>([]);
  const first = useRef<Joinable | null>(null);
  const loadedAs = (connectionId: string, table: string) => {
    first.current ??= { connectionId, path: [table] };
    onTable(first.current);
  };

  const goOn = async (signal: AbortSignal) => {
    let connectionId: string | null = null;
    for (let file = rest.current.shift(); file !== undefined; file = rest.current.shift()) {
      const { name } = file;
      const fails = (problem: FileProblem) => setStage({ kind: "failed", name, problem });
      const working = (percent: number | null) =>
        setStage({ kind: "working", doing: "uploading", name, percent });
      working(0);
      if (connectionId === null) {
        const found = await place(signal);
        if (signal.aborted) return;
        if (typeof found !== "string") return fails(found);
        connectionId = found;
      }
      const sent = await uploadFile({
        base: baseOf(connectionId),
        file,
        signal,
        formatSize,
        onProgress: (bytes, total) => working(total > 0 ? (bytes / total) * 100 : null),
      });
      if (signal.aborted) return;
      if (!sent.ok) return fails(sent.problem);
      const { id, fileName, size } = sent.upload;
      const uploaded = { file: { id, fileName, size }, connectionId };
      const done = await load(uploaded, signal, null);
      if (done.kind === "stopped") return;
      if (done.kind !== "loaded") return setStage({ ...done, uploaded });
      loadedAs(connectionId, done.table);
    }
    setStage({ kind: "idle" });
  };

  /** What the person said about the one that was waiting; the others go on after it. */
  const settle = async (how: "replace" | "apart") => {
    if (stage.kind !== "taken") return;
    const { uploaded, table, tableId } = stage;
    const signal = begin();
    let done: Loaded = { kind: "taken", table, tableId };
    if (how === "replace" && tableId !== null) {
      done = await load(uploaded, signal, { table, replaces: tableId });
    } else {
      for (let attempt = 2; done.kind === "taken" && attempt < 50; attempt += 1) {
        done = await load(uploaded, signal, { table: apartName(table, attempt) });
      }
    }
    if (done.kind === "stopped") return;
    if (done.kind !== "loaded") return setStage({ ...done, uploaded });
    loadedAs(uploaded.connectionId, done.table);
    await goOn(signal);
  };

  return {
    stage,
    take: async (given: readonly File[]) => {
      if (files === null || given.length === 0) return;
      rest.current = [...given];
      first.current = null;
      await goOn(begin());
    },
    settle,
    /** The one that could not be read as it was is loaded: the person said how. */
    wasLoaded: async (connectionId: string, table: string) => {
      loadedAs(connectionId, table);
      await goOn(begin());
    },
    /** The one that could not be read is not wanted: nothing of it is left behind. */
    discard: async () => {
      if (stage.kind !== "unread") return;
      const { file, connectionId } = stage.uploaded;
      await sendJson(`${baseOf(connectionId)}/${encodeURIComponent(file.id)}`, "DELETE", undefined);
      await goOn(begin());
    },
    /** What was being done is left. */
    stop: () => {
      abort.current?.abort();
      rest.current = [];
      setStage({ kind: "idle" });
    },
  };
}
