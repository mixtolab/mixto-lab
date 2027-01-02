"use client";

/**
 * The calculated column that is being made over the rows of a table (ADR 0520): its rows with what each formula gives,
 * worked out here while it is written, and what there is to say of them.
 */
import type { DatasetColumn } from "@mixto/core";
import { zoneClock } from "@mixto/core/zone-clock";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FormulaHandle } from "@/components/formula-editor/formula-editor";
import { type ColumnFacts, lookForFacts } from "@/lib/calculated-column/facts";
import {
  type Making,
  type MakingTable,
  NEW_COLUMN,
  readMaking,
  servesNow,
  startNew,
  startWith,
  usableColumns,
  usedColumns,
  withOperand,
} from "@/lib/calculated-column/making";
import { createCalculator } from "@/lib/calculated-column/table";
import type { RunResponseDto } from "@/lib/dataset-api";
import { shownColumns } from "@/lib/dataset-table/table-data";
import { type Cells, cellsOf, type TableRows } from "@/lib/dataset-table/table-rows";
import { type TableWords, tableWords } from "@/lib/formula-editor/words";
import { inTurns } from "@/lib/in-turns";
import type { TableEnvironment } from "../results-grid";

/** Where the workspace does not say its zone, days are those of the universal time. */
const NO_ZONE = "UTC";
/** How long the values of a new column take to come in, all of them. */
const COMES_IN = 900;
const NO_COLUMNS: readonly DatasetColumn[] = [];

interface Found {
  readonly of: Cells;
  readonly rows: TableRows["rows"];
  readonly facts: ColumnFacts;
}

export type MakingDesk = ReturnType<typeof useMaking>;

export function useMaking({
  read,
  drafted,
  environment,
  opens,
  onChange,
}: {
  /** What the source brought. */
  read: RunResponseDto | null;
  /** The columns of the draft. */
  drafted: readonly DatasetColumn[];
  environment: TableEnvironment;
  /** The column the screen opens with. */
  opens: string | null;
  /** One that is already there is changed while it is being written. */
  onChange: (next: DatasetColumn) => void;
}) {
  const t = useTranslations("datasets.calculated");
  const { timeZone = NO_ZONE, currency = null, weekStart = 1 } = environment;
  const [calculate] = useState(createCalculator);
  const [lookedFor] = useState(createCalculator);
  // biome-ignore lint/correctness/useExhaustiveDependencies: today is that of when the rows were read
  const settings = useMemo(
    () => ({ timezone: timeZone, weekStart, today: zoneClock(timeZone).dateAt(Date.now()) }),
    [timeZone, weekStart, read],
  );
  const bands = useMemo(() => [t("bands.low"), t("bands.middle"), t("bands.high")], [t]);

  const [said, setSaid] = useState<Making | null>(() => {
    const column = drafted.find((one) => one.name === opens);
    return column?.formula === undefined
      ? null
      : startWith(column, { columns: drafted, currency, numbersOf: () => [], bands });
  });
  const candidate = said?.of === null ? said.column : null;
  const declared = useMemo(
    () => (candidate === null ? drafted : [...drafted, candidate]),
    [drafted, candidate],
  );
  const table = useMemo(
    () => (read === null ? null : calculate(read, declared, settings)),
    [read, declared, settings, calculate],
  );
  /** Each column of `table`, as the draft says it. */
  const all = useMemo(() => shownColumns(table?.columns ?? null, declared), [table, declared]);
  const shown = useMemo(
    () => (candidate === null ? all : all.filter((one) => one.name !== NEW_COLUMN)),
    [all, candidate],
  );
  // One that is already there is what the draft says of it, whoever changed it.
  const there =
    said === null || said.of === null ? null : shown.find((one) => one.name === said.of);
  const making = useMemo<Making | null>(
    () =>
      said === null || there === undefined
        ? null
        : there === null
          ? said
          : { ...said, column: there },
    [said, there],
  );

  const place: MakingTable = useMemo(
    () => ({
      columns: shown,
      currency,
      bands,
      numbersOf: (name) => {
        const at = shown.findIndex((one) => one.name === name);
        if (table === null || at < 0) return [];
        const cells = cellsOf(table, at);
        const numbers: number[] = [];
        for (let row = 0; row < table.rows.length; row += 1) {
          const value = cells(row);
          if (value !== null && value !== undefined) numbers.push(Number(value));
        }
        return numbers;
      },
    }),
    [shown, currency, bands, table],
  );
  const of = making?.of ?? null;
  const active = making !== null;
  const usable = useMemo(
    () => (active ? usableColumns({ of }, shown) : NO_COLUMNS),
    [active, of, shown],
  );
  const usableNames = useMemo(() => new Set(usable.map((one) => one.name)), [usable]);
  const words: TableWords = useMemo(() => tableWords(usable), [usable]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it says comes out of its sentence
  const reading = useMemo(
    () => (making === null ? null : readMaking(making, place)),
    [making?.of, making?.recipe, place],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: the same ones while its sentence is the same
  const uses = useMemo(
    () => (making === null ? new Set<string>() : usedColumns(making)),
    [making?.recipe, making?.column?.formula],
  );

  // ── What there is to say of its rows ─────────────────────────────────────────────────
  const name = making?.column == null ? null : (making.of ?? NEW_COLUMN);
  const at = name === null ? -1 : all.findIndex((one) => one.name === name);
  const column = at < 0 ? undefined : table?.columns[at];
  const own = table?.own;
  const cells = (at < 0 ? null : own?.[at - (all.length - own.length)]) ?? null;
  const formula = making?.column?.formula;
  const [found, setFound] = useState<Found | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: with the same values, there is the same to say
  useEffect(() => {
    if (cells === null || table === null || formula === undefined) return;
    if (column?.masked === true || column?.unmade === true) return;
    function* work(whole: TableRows, values: Cells, by: NonNullable<typeof formula>) {
      const facts = yield* lookForFacts(whole, at, by, settings);
      setFound({ of: values, rows: whole.rows, facts });
    }
    return inTurns(work(table, cells, formula));
  }, [cells]);
  // Until those of this formula are known, the ones before stay: they arrive in an instant.
  const facts = cells !== null && found !== null && found.rows === table?.rows ? found.facts : null;

  const [onlyEmpty, setOnlyEmpty] = useState(false);
  const [fresh, setFresh] = useState(false);
  const coming = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(coming.current), []);

  // ── What is touched ──────────────────────────────────────────────────────────────────
  const editor = useRef<FormulaHandle>(null);
  /** Its formula is being written: what is touched goes in it. */
  const [writing, setWriting] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const byHand = making?.recipe?.kind === "formula";
  const problem = reading?.problem ?? null;
  const isNew = making !== null && making.of === null;
  /** A column that is touched goes in the sentence; in one that is already there, only if it waits for it. */
  const takes =
    making !== null &&
    (byHand ? isNew || writing : making.slot !== null || (isNew && making.last !== null));

  const change = (next: Making) => {
    setSaid(next);
    if (making?.column == null && next.column !== null) {
      clearTimeout(coming.current);
      setFresh(true);
      coming.current = setTimeout(() => setFresh(false), COMES_IN);
    }
    if (next.column === null) setOnlyEmpty(false);
    const changed = next.of !== null && next.column !== null && next.column !== making?.column;
    if (changed && next.column !== null) onChange(next.column);
  };
  const open = (next: Making | null) => {
    setSaid(next);
    setWriting(next?.of === null);
    setSuggesting(false);
    setFound(null);
    setOnlyEmpty(false);
    setFresh(false);
  };
  return {
    making,
    isNew,
    /** The name it goes by among those that are seen; `null`: it gives nothing yet. */
    name,
    /** As the table sees it. */
    seen: at < 0 ? null : (all[at] ?? null),
    editor,
    onWriting: () => setWriting(true),
    onSuggesting: setSuggesting,
    /** What is wrong with it, once it is not half written. */
    problem,
    isUnfinished: problem !== null && (problem.unfinished || suggesting),
    takes,
    serves: (one: string): boolean | null => {
      const found = takes ? shown.find((other) => other.name === one) : undefined;
      return making === null || found === undefined ? null : servesNow(making, found, usableNames);
    },
    place: (one: string) => {
      if (making === null) return;
      if (!byHand) return change(withOperand(making, { kind: "column", name: one }, place));
      const word = words.column(one);
      if (word !== null) editor.current?.put(word);
    },
    uses,
    /** The rows, with what each calculated column gives. */
    table,
    all,
    /** Without the one that has not been added. */
    shown,
    /** The table it is made in. */
    in: place,
    usable,
    words,
    reading,
    facts,
    /** Its values are of someone who may not see them, or it has none. */
    closed:
      column?.masked === true
        ? ("masked" as const)
        : column?.unmade === true
          ? ("unmade" as const)
          : null,
    fresh,
    only: onlyEmpty && facts !== null && facts.empty.length > 0 ? facts.empty : null,
    setOnlyEmpty,
    change,
    start: () => open(startNew()),
    openOn: (one: DatasetColumn) => open(startWith(one, place)),
    close: () => open(null),
    /** The same over other rows of the table, those that were looked for in all of it. */
    over: (rows: TableRows) => lookedFor(rows, drafted, settings),
  };
}
