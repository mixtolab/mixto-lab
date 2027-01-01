"use client";

/**
 * Which rows of a table are being looked at (ADR 0392). Of the ones that were read, they are found
 * here; when those are not all of them, they can be looked for where they are, and what comes back
 * takes the place of the ones that were read for as long as the same is asked of it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { RunColumnDto } from "@/lib/dataset-api";
import type { ApiFailure, ApiResult } from "@/lib/dataset-client";
import { type Look, rowsLooked, sameLook, withLook } from "@/lib/dataset-table/looking";
import type { RowLookDto } from "@/lib/dataset-table/looks-api";

export interface TableRows {
  readonly columns: readonly RunColumnDto[];
  readonly rows: readonly (readonly unknown[])[];
  /** There are more than these. */
  readonly truncated: boolean;
  /** How many there are in all, when some were looked for and it could be counted. */
  readonly matching?: number | null | undefined;
}

export type SeekRows = (
  looks: readonly RowLookDto[],
  confirmRead: { readonly bytesRead: number | null } | undefined,
  signal: AbortSignal,
) => Promise<ApiResult<TableRows>>;

interface Said {
  /** The rows it was said over: with others, nothing was said. */
  readonly of: TableRows["rows"];
  readonly chosen: readonly Look[];
  /** What the whole table answered, and to what. */
  readonly found: { readonly to: readonly Look[]; readonly base: TableRows } | null;
  readonly failure: ApiFailure | null;
}

const NOTHING: readonly Look[] = [];

export type Looks = ReturnType<typeof useLooks>;

/** `seek`: how they are looked for in all of it; `null` if its source does not know how. */
export function useLooks(read: TableRows | null, seek: SeekRows | null) {
  const [said, setSaid] = useState<Said | null>(null);
  const [asking, setAsking] = useState<AbortController | null>(null);
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => () => leaving.current?.abort(), []);

  const now = said !== null && said.of === read?.rows ? said : null;
  const chosen = now?.chosen ?? NOTHING;
  // What was found still answers if everything it was asked is still asked.
  const found =
    now?.found?.to.every((one) => chosen.some((other) => sameLook(one, other))) === true
      ? now.found
      : null;
  const base = found?.base ?? read;
  const looked = useMemo(() => {
    const left = chosen.filter((one) => !found?.to.some((other) => sameLook(one, other)));
    return base === null || left.length === 0 ? null : rowsLooked(base.rows, left);
  }, [base, chosen, found]);

  const stop = () => {
    leaving.current?.abort();
    leaving.current = null;
    setAsking(null);
  };
  const say = (next: readonly Look[]) => {
    if (read === null) return;
    stop();
    setSaid({ of: read.rows, chosen: next, found, failure: null });
  };
  const names = read?.columns.map((column) => column.name) ?? [];
  // The source knows its columns by their name: two with the same one cannot be told apart.
  const named = new Set(names).size === names.length && !names.includes("");
  return {
    chosen,
    /** The place in `base` of each row that is looked at; `null`: all of them are. */
    looked,
    /** The rows over which it is said: those that were read, or what the whole table answered. */
    base,
    whole: found !== null,
    named,
    choose: (at: number, next: Look | null) => say(withLook(chosen, at, next)),
    clear: () => say(NOTHING),
    // With nothing else asked of what was found, looking again would bring the same.
    canSeek: seek !== null && named && base?.truncated === true && looked !== null,
    seeking: asking !== null,
    failure: now?.failure ?? null,
    stop,
    forgive: () => setSaid((before) => (before === null ? null : { ...before, failure: null })),
    /** Looks for them in the whole table. `confirmRead`: what the person accepted to read. */
    seek: (confirmRead?: { readonly bytesRead: number | null }) => {
      if (seek === null || read === null || chosen.length === 0) return;
      stop();
      const controller = new AbortController();
      leaving.current = controller;
      setAsking(controller);
      void seek(
        chosen.map((one) => one.of),
        confirmRead,
        controller.signal,
      ).then((answer) => {
        if (controller.signal.aborted) return;
        leaving.current = null;
        setAsking(null);
        setSaid({
          of: read.rows,
          chosen,
          found: answer.ok ? { to: chosen, base: answer.value } : found,
          failure: answer.ok ? null : answer,
        });
      });
    },
  };
}
