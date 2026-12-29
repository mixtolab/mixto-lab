/**
 * The rows of a result as a table by columns in a single `ArrayBuffer` (ADR 0189, second round). It
 * is how they travel to the shape thread: the process builds the table once and releases the rows,
 * and for each stretch sends the thread a copy of the buffer that is transferred without going
 * through the structured clone (`copyForTurn`). The thread reads it cell by cell (`packedCells`) and
 * detaches it on finishing its stretch (`releasePacked`): its memory is freed at once, without
 * waiting for the collector.
 *
 * Each column keeps, per row, a mark of which value it has (null, false, true, number, text or
 * other), the number if there is one (`Float64Array`: it keeps `-0` and `NaN`) and the code of the
 * text or of the other value. Each distinct text of a column is kept once (a dictionary): in latin1
 * if all its letters fit in a byte, and if not, in UTF-16 as is, with its loose surrogates. That way
 * reading the table gives exactly the same cells as the rows. What is not text, number, boolean or
 * null (an object or a list of a `json` column) goes apart, in `others`, and travels with the
 * structured clone as before. A column with almost all distinct texts uses no dictionary and keeps
 * each text in the order of the rows (`DICTIONARY_SHARE`). A cell that is missing (a shorter row) or
 * that is `undefined` is read as null, the same as the engine reads it (`row[index] ?? null`); what
 * is left over of a longer row is not kept, because the engine never reads it.
 */
import type { CommonValue, JsonValue } from "@mixto/connectors";
import type { QueryResult } from "./execute";
import { resultMemoryBytes } from "./result-memory";

const NULL = 0;
const FALSE = 1;
const TRUE = 2;
const NUMBER = 3;
const TEXT = 4;
const OTHER = 5;

/** Where each part of a column is in the buffer, in bytes; -1 if the column does not need it. */
export interface PackedColumn {
  readonly tags: number;
  readonly numbers: number;
  readonly codes: number;
  /** The start of each dictionary text in `data`, and one more at the end. */
  readonly starts: number;
  /** 1 if the text goes in UTF-16, 0 if in latin1. */
  readonly wide: number;
  readonly data: number;
  readonly entries: number;
}

export interface PackedRows {
  readonly columns: QueryResult["columns"];
  readonly truncated: boolean;
  readonly count: number;
  readonly buffer: ArrayBuffer;
  readonly layout: readonly PackedColumn[];
  readonly others: readonly JsonValue[];
}

/** A letter that does not fit in a byte: any UTF-16 unit from 0x100, surrogates included. */
const NOT_LATIN1 = /[Ā-￿]/;
const align = (bytes: number): number => Math.ceil(bytes / 8) * 8;
/** What a text takes up in the table: one byte per letter in latin1, two in UTF-16. */
const textBytes = (text: string): number => (NOT_LATIN1.test(text) ? 2 * text.length : text.length);

/**
 * A column keeps a dictionary (each distinct text once) while its distinct texts are at most a
 * quarter of the rows (and no fewer than `DICTIONARY_FLOOR`). If they go beyond that, the column
 * drops the dictionary and keeps each text in the order of the rows: with almost all distinct texts
 * (an instant, a code) the dictionary saves nothing and its `Map` would weigh as much as the texts.
 * The cells read are the same both ways.
 */
const DICTIONARY_SHARE = 4;
const DICTIONARY_FLOOR = 256;
/** How many rows a batch builds before looking at the clock (`packRowsInTurns`). */
const BLOCK_ROWS = 512;
/** The most a batch of `packRowsInTurns` runs before yielding the turn, in ms. */
export const PACK_SLICE_MS = 8;

interface Plan {
  numbers: boolean;
  codes: boolean;
  /** The distinct texts and their code; `undefined` if the column dropped the dictionary. */
  dictionary: Map<string, number> | undefined;
  /** The bytes of each dictionary text, by code. */
  sizes: number[];
  /** The texts it keeps: the distinct ones with a dictionary, all without it. */
  entries: number;
  /** Its bytes, with a dictionary and without it (the second counts each text cell). */
  dictionaryBytes: number;
  allBytes: number;
  textCells: number;
}

function planCell(plan: Plan, value: CommonValue | undefined, limit: number): void {
  if (typeof value === "number") plan.numbers = true;
  else if (typeof value === "string") {
    plan.codes = true;
    plan.textCells += 1;
    const { dictionary } = plan;
    if (dictionary === undefined) {
      plan.allBytes += textBytes(value);
      return;
    }
    const code = dictionary.get(value);
    if (code !== undefined) {
      plan.allBytes += plan.sizes[code] ?? 0;
      return;
    }
    const bytes = textBytes(value);
    dictionary.set(value, dictionary.size);
    plan.sizes.push(bytes);
    plan.dictionaryBytes += bytes;
    plan.allBytes += bytes;
    if (dictionary.size > limit) {
      plan.dictionary = undefined;
      plan.sizes = [];
    }
  } else if (value !== null && value !== undefined && typeof value !== "boolean") plan.codes = true;
}

/**
 * Builds the table in steps: each `yield` leaves `BLOCK_ROWS` rows done (first the plan of all, then the
 * filling). The rows do not change meanwhile (those of a result are not touched after reading them); if
 * they changed, the filling notices and throws instead of writing out of place.
 */
function* packing(
  input: Pick<QueryResult, "columns" | "rows" | "truncated">,
): Generator<void, PackedRows> {
  const { rows, columns } = input;
  const count = rows.length;
  const limit = Math.max(DICTIONARY_FLOOR, Math.floor(count / DICTIONARY_SHARE));
  const plans: Plan[] = columns.map(() => ({
    numbers: false,
    codes: false,
    dictionary: new Map<string, number>(),
    sizes: [],
    entries: 0,
    dictionaryBytes: 0,
    allBytes: 0,
    textCells: 0,
  }));
  for (let first = 0; first < count; first += BLOCK_ROWS) {
    const last = Math.min(count, first + BLOCK_ROWS);
    plans.forEach((plan, index) => {
      for (let at = first; at < last; at += 1) planCell(plan, rows[at]?.[index], limit);
    });
    yield;
  }
  let bytes = 0;
  const take = (size: number): number => {
    const at = bytes;
    bytes += align(size);
    return at;
  };
  const layout: PackedColumn[] = plans.map((plan) => {
    const entries = plan.dictionary === undefined ? plan.textCells : plan.dictionary.size;
    plan.entries = entries;
    return {
      tags: take(count),
      numbers: plan.numbers ? take(8 * count) : -1,
      codes: plan.codes ? take(4 * count) : -1,
      starts: entries > 0 ? take(4 * (entries + 1)) : -1,
      wide: entries > 0 ? take(entries) : -1,
      data:
        entries > 0
          ? take(plan.dictionary === undefined ? plan.allBytes : plan.dictionaryBytes)
          : -1,
      entries,
    };
  });
  const buffer = new ArrayBuffer(bytes);
  const raw = Buffer.from(buffer);
  const others: JsonValue[] = [];
  const fills = layout.map((place, index) =>
    columnFill(buffer, raw, place, plans[index], count, others),
  );
  for (let first = 0; first < count; first += BLOCK_ROWS) {
    const last = Math.min(count, first + BLOCK_ROWS);
    fills.forEach((fill, index) => {
      for (let at = first; at < last; at += 1) fill(at, rows[at]?.[index]);
    });
    yield;
  }
  layout.forEach((place, index) => {
    const plan = plans[index];
    if (place.entries === 0 || plan === undefined) return;
    const starts = new Uint32Array(buffer, place.starts, place.entries + 1);
    const expected = plan.dictionary === undefined ? plan.allBytes : plan.dictionaryBytes;
    // What is written has to be what was planned: if not, the rows changed while it was being
    // built.
    if (starts[place.entries] !== expected) throw changedRows();
  });
  return { columns: input.columns, truncated: input.truncated, count, buffer, layout, others };
}

const changedRows = (): Error => new Error("The rows changed while they were being packed");

/** What writes a cell of a column in its place in the buffer. */
function columnFill(
  buffer: ArrayBuffer,
  raw: Buffer,
  place: PackedColumn,
  plan: Plan | undefined,
  count: number,
  others: JsonValue[],
): (at: number, value: CommonValue | undefined) => void {
  const tags = new Uint8Array(buffer, place.tags, count);
  const numbers = place.numbers < 0 ? undefined : new Float64Array(buffer, place.numbers, count);
  const codes = place.codes < 0 ? undefined : new Uint32Array(buffer, place.codes, count);
  const starts =
    place.entries > 0 ? new Uint32Array(buffer, place.starts, place.entries + 1) : undefined;
  const wide = place.entries > 0 ? new Uint8Array(buffer, place.wide, place.entries) : undefined;
  const dataBytes =
    plan === undefined ? 0 : plan.dictionary === undefined ? plan.allBytes : plan.dictionaryBytes;
  const dictionary = plan?.dictionary;
  // The next text kept and where: with a dictionary, the texts appear for the first time in the
  // same order as in the plan, so its code is the next one.
  let next = 0;
  let offset = 0;
  const store = (text: string): number => {
    if (starts === undefined || wide === undefined || next >= place.entries) throw changedRows();
    const isWide = NOT_LATIN1.test(text);
    const size = isWide ? 2 * text.length : text.length;
    if (offset + size > dataBytes) throw changedRows();
    starts[next] = offset;
    wide[next] = isWide ? 1 : 0;
    offset += raw.write(text, place.data + offset, isWide ? "utf16le" : "latin1");
    starts[next + 1] = offset;
    next += 1;
    return next - 1;
  };
  return (at, value) => {
    if (value === null || value === undefined) tags[at] = NULL;
    else if (value === false) tags[at] = FALSE;
    else if (value === true) tags[at] = TRUE;
    else if (typeof value === "number") {
      if (numbers === undefined) throw changedRows();
      tags[at] = NUMBER;
      numbers[at] = value;
    } else if (typeof value === "string") {
      if (codes === undefined) throw changedRows();
      tags[at] = TEXT;
      if (dictionary === undefined) {
        codes[at] = store(value);
        return;
      }
      const code = dictionary.get(value);
      if (code === undefined || code > next) throw changedRows();
      codes[at] = code === next ? store(value) : code;
    } else {
      if (codes === undefined) throw changedRows();
      tags[at] = OTHER;
      codes[at] = others.length;
      others.push(value);
    }
  };
}

/** Builds the table at once, without yielding the turn. For small things (and tests). */
export function packRows(input: Pick<QueryResult, "columns" | "rows" | "truncated">): PackedRows {
  const steps = packing(input);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

export interface PackTurns {
  /**
   * Whoever no longer waits: it is looked at between batches, and the promise fails with what cut
   * it.
   */
  readonly signal?: AbortSignal | undefined;
  /** The most a batch runs, in ms (`PACK_SLICE_MS`). */
  readonly sliceMs?: number | undefined;
  /** The clock, in ms. Tests change it so as not to depend on the machine's. */
  readonly now?: (() => number) | undefined;
  /** How the turn is yielded: the one all the builds of the process share (`SharedTurns`). */
  readonly yieldTurn?: (() => Promise<void>) | undefined;
}

/**
 * The turn all the builds of the process share: in each round of the event loop only one's batch
 * runs, the first in the queue, and whoever finishes their batch goes back to the end. If each build
 * yielded with its own `setImmediate`, Node would run in the same round the batches of all those
 * waiting, and twenty builds at once would leave the process some 150 ms without serving a timer
 * (measured in ADR 0189).
 *
 * The queue has at most one build per open shape request, and the thread pool bounds how many there
 * are (`SHAPE_QUEUE_MAX` plus those running): it needs no cap of its own.
 */
export class SharedTurns {
  readonly #waiting: (() => void)[] = [];
  #scheduled = false;
  readonly #defer: (run: () => void) => void;

  /**
   * `defer` leaves something for the next round of the loop (`setImmediate`: what is asked while a
   * round runs is left for the next one, that way timers pass between two batches). Tests change it
   * to run rounds by hand.
   */
  constructor(defer: (run: () => void) => void = (run) => setImmediate(run)) {
    this.#defer = defer;
  }

  /** Waits for the turn: it resolves in a round in which no other build runs. */
  readonly next = (): Promise<void> =>
    new Promise((resolve) => {
      this.#waiting.push(resolve);
      if (this.#scheduled) return;
      this.#scheduled = true;
      this.#defer(this.#give);
    });

  readonly #give = (): void => {
    const next = this.#waiting.shift();
    if (this.#waiting.length === 0) this.#scheduled = false;
    else this.#defer(this.#give);
    next?.();
  };
}

const sharedTurns = new SharedTurns();

/**
 * Builds the table in batches: none runs more than `sliceMs` (plus what a block of `BLOCK_ROWS` rows
 * takes) without yielding the turn, that way the process keeps serving meanwhile. Before the first it
 * also yields: whoever calls it has just weighed the rows, and that already took its time. If the
 * signal is cut, it fails with its reason and what was built is left for the collector. When it ends
 * it keeps nothing of the rows.
 */
export async function packRowsInTurns(
  input: Pick<QueryResult, "columns" | "rows" | "truncated">,
  turns: PackTurns = {},
): Promise<PackedRows> {
  const sliceMs = turns.sliceMs ?? PACK_SLICE_MS;
  const now = turns.now ?? (() => performance.now());
  const yieldTurn = turns.yieldTurn ?? sharedTurns.next;
  const steps = packing(input);
  for (;;) {
    await yieldTurn();
    turns.signal?.throwIfAborted();
    const start = now();
    for (;;) {
      const step = steps.next();
      if (step.done === true) return step.value;
      if (now() - start >= sliceMs) break;
    }
  }
}

/** What the table takes up outside `others`, in bytes. */
export const packedBytes = (packed: PackedRows): number => packed.buffer.byteLength;

/**
 * What a shape request weighs while it is in progress, in bytes: the larger of what its rows
 * weighed (`resultMemoryBytes`, the usual count) and what the request keeps after building its
 * table, the table and what goes outside it (`others`). That way a request never counts less than
 * before, and the size caps (`shapeRowsMb`) still hold.
 *
 * What lasts only a while is not counted here, as the clone of the rows in each stretch was not
 * counted before ADR 0189: while the table is built the rows and the table live together, and while
 * a stretch runs, the table and its copy in the thread. Each of those is at most what the request
 * already reserves, so everything of the requests in progress is at most twice what is reserved;
 * the measurement with the queue full (`shape-measure.ts --cola`) checks that this fits in the
 * size.
 */
export function packedWeight(packed: PackedRows, rowsBytes: number): number {
  const others = packed.others.length === 0 ? 0 : resultMemoryBytes({ rows: [packed.others] });
  return Math.max(rowsBytes, packedBytes(packed) + others);
}

/**
 * What is sent to the thread in a stretch: the same table with a copy of its buffer, to pass it in
 * the transfer list. The process table does not change: it serves for the next stretch and for a new
 * thread if this one falls.
 */
export function copyForTurn(packed: PackedRows): {
  readonly packed: PackedRows;
  readonly transfer: ArrayBuffer;
} {
  const buffer = packed.buffer.slice(0);
  return { packed: { ...packed, buffer }, transfer: buffer };
}

/** Releases the memory of the table at once. Reading it afterwards is an error. */
export function releasePacked(packed: PackedRows): void {
  if (!packed.buffer.detached) packed.buffer.transfer(0);
}

/** One cell per row and column, like `row[index] ?? null`. */
export interface PackedCells {
  readonly count: number;
  cell(at: number, index: number): CommonValue;
}

/** The reading of the table. Each distinct text is decoded only once, the first time it is read. */
export function packedCells(packed: PackedRows): PackedCells {
  const readers: ((at: number) => CommonValue)[] = [];
  const readerOf = (index: number): ((at: number) => CommonValue) => {
    const known = readers[index];
    if (known !== undefined) return known;
    const place = packed.layout[index];
    const reader = place === undefined ? () => null : columnReader(packed, place);
    readers[index] = reader;
    return reader;
  };
  return {
    count: packed.count,
    cell: (at, index) => readerOf(index)(at),
  };
}

/**
 * The rows of a table, for what needs to walk them whole (the period comparison in the shape
 * thread, ADR 0264). They are the same cells `packedCells` reads.
 */
export function unpackRows(
  packed: PackedRows,
): Pick<QueryResult, "columns" | "rows" | "truncated"> {
  const cells = packedCells(packed);
  const { columns, truncated, count } = packed;
  const rows = Array.from({ length: count }, (_, at) =>
    columns.map((_column, index) => cells.cell(at, index)),
  );
  return { columns, rows, truncated };
}

function columnReader(packed: PackedRows, place: PackedColumn): (at: number) => CommonValue {
  const { buffer, count, others } = packed;
  if (buffer.detached) throw new Error("The packed rows were already released");
  const tags = new Uint8Array(buffer, place.tags, count);
  const numbers = place.numbers < 0 ? undefined : new Float64Array(buffer, place.numbers, count);
  const codes = place.codes < 0 ? undefined : new Uint32Array(buffer, place.codes, count);
  const starts = place.entries > 0 ? new Uint32Array(buffer, place.starts, place.entries + 1) : [];
  const wide = place.entries > 0 ? new Uint8Array(buffer, place.wide, place.entries) : [];
  const raw = Buffer.from(buffer);
  const texts: (string | undefined)[] = new Array(place.entries);
  const text = (code: number): string => {
    const known = texts[code];
    if (known !== undefined) return known;
    const start = place.data + (starts[code] ?? 0);
    const end = place.data + (starts[code + 1] ?? 0);
    const decoded = raw.toString(wide[code] === 1 ? "utf16le" : "latin1", start, end);
    texts[code] = decoded;
    return decoded;
  };
  return (at) => {
    switch (tags[at]) {
      case FALSE:
        return false;
      case TRUE:
        return true;
      case NUMBER:
        return numbers?.[at] ?? null;
      case TEXT:
        return text(codes?.[at] ?? 0);
      case OTHER:
        return others[codes?.[at] ?? 0] ?? null;
      default:
        return null;
    }
  };
}
