/**
 * How long the shape engine takes with a large result (ADR 0160, «Cost, measured»). It is not a test: a time
 * depends on the machine. It is run by hand:
 *
 * pnpm exec tsx packages/query/src/measure/shape-measure.ts <zone> [rows]
 *
 * The zone (IANA) is that of the fake workspace: the filter by day depends on it.
 *
 * pnpm exec tsx packages/query/src/measure/shape-measure.ts <zone> [rows] --hilo
 *
 * With `--hilo` it runs only the worst case in separate threads and measures how much extra a 10 ms timer
 * waits in the process thread and how much resident memory the whole process gets to have (its threads
 * included) and how much the shapes added to it. `--talla=<small|medium|large>` takes from `SIZE_MACHINES`
 * how many threads run at once, the memory cap of each and the budget (without it, the small one). It exits
 * with an error if a thread fails, if the timer waits more than `TIMER_LATE_MAX_MS` or if the process passes
 * `RSS_BUDGET_MB` with what the shapes added; the last line (`medida: {…}`) is read by
 * `shape-measure.test.ts`. `--hilos=<n>` and `--memoria=<MiB>` change those of the size to see where it stops
 * being enough, and `--relleno=<letters>` widens `producto` to test with a result of more bytes.
 *
 * `--cola` also fills the queue: while the worst case runs, the process has other rows waiting, until those
 * of the worst case and those waiting weigh, according to `resultMemoryBytes`, what the size leaves to the
 * requests in progress (`shapeRowsMb`). It is the most the thread pool lets there be in the process (ADR
 * 0175, «Fourth round»). `--cola=<MiB>` asks for another cap, to see where it stops being enough. The line
 * says how much the worst case rows weigh according to that calculation, how much they really take up on the
 * heap and how long the calculation takes.
 *
 * `--etapas` measures how much each stage of the worst case weighs apart (ADR 0189): it runs once per stage
 * in a separate process (`--hasta=<filas|hilo|copia|motor|salida>`), three times, and the difference is the
 * stage. Then it says what stays alive of each one, runs the variants of the worst case (`--variante=<name>`)
 * and looks for the smallest thread cap with which it fits.
 *
 * The data is invented and comes from a fixed calculation. By default, 100,000 rows, the factory row cap of a
 * result (`QUERY_MAX_ROWS`).
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deserialize, getHeapStatistics, serialize, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { gunzipSync, gzipSync } from "node:zlib";
import type { CommonType, Row } from "@mixto/connectors";
import { APP_SERVER_MEMORY_MB, type PageShape, SIZE_MACHINES, SIZE_NAMES } from "@mixto/core";
import {
  copyForTurn,
  type PackedRows,
  packedWeight,
  packRows,
  packRowsInTurns,
  releasePacked,
} from "../packed-rows";
import { resultMemoryBytes } from "../result-memory";
import { type ShapeFieldRef, shapePacked, shapeResult } from "../shape";

const THREAD_FLAG = "--hilo";
const MEMORY_FLAG = "--memoria=";
const THREADS_FLAG = "--hilos=";
const SIZE_FLAG = "--talla=";
const PAD_FLAG = "--relleno=";
const QUEUE_FLAG = "--cola";
const STAGES_FLAG = "--etapas";
const UNTIL_FLAG = "--hasta=";
const VARIANT_FLAG = "--variante=";
const GENERATOR_FLAG = "--generador=";
const TRAVEL_FLAG = "--viaje=";
const VALUED = [
  GENERATOR_FLAG,
  TRAVEL_FLAG,
  MEMORY_FLAG,
  THREADS_FLAG,
  SIZE_FLAG,
  PAD_FLAG,
  QUEUE_FLAG,
  UNTIL_FLAG,
  VARIANT_FLAG,
];
const flagText = (flag: string): string | undefined =>
  process.argv.find((arg) => arg.startsWith(flag))?.slice(flag.length);
/**
 * A whole number from a flag; one that is not understood stops the measurement, it does not change
 * it.
 */
const wholeOf = (flag: string, fallback: number, min: number): number => {
  const text = flagText(flag);
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < min) throw new Error(`${flag}${text} is not valid`);
  return value;
};
const sizeText = flagText(SIZE_FLAG);
const size = SIZE_NAMES.find((name) => name === sizeText);
if (sizeText !== undefined && size === undefined) {
  throw new Error(`${SIZE_FLAG}${sizeText}: use ${SIZE_NAMES.join(", ")}`);
}
/** The size the threads, the cap of each and the budget come from (small if not said). */
const MACHINE = SIZE_MACHINES[size ?? "small"];
/** How many threads run the worst case at once: those of the size, unless `--hilos`. */
const THREADS = wholeOf(THREADS_FLAG, MACHINE.shapeWorkers, 1);
/** The memory cap of each thread, in MiB: that of the size, unless `--memoria`. */
const THREAD_MEMORY_MB = wholeOf(MEMORY_FLAG, MACHINE.shapeWorkerMemoryMb, 1);
/** Extra letters in `producto`, to see with a wider result (the cap is in bytes). */
const PAD = "x".repeat(wholeOf(PAD_FLAG, 0, 0));
/**
 * What the rows weigh at most in the process, in MiB: that of the size with `--cola`, another with
 * `--cola=<MiB>`; without the flag, only those of the worst case.
 */
const QUEUE_MB = process.argv.includes(QUEUE_FLAG)
  ? MACHINE.shapeRowsMb
  : flagText(`${QUEUE_FLAG}=`) === undefined
    ? undefined
    : wholeOf(`${QUEUE_FLAG}=`, MACHINE.shapeRowsMb, 1);
const args = process.argv
  .slice(2)
  .filter(
    (arg) =>
      arg !== THREAD_FLAG &&
      arg !== QUEUE_FLAG &&
      arg !== STAGES_FLAG &&
      !VALUED.some((flag) => arg.startsWith(flag)),
  );
const inThread = process.argv.includes(THREAD_FLAG);
const byStages = process.argv.includes(STAGES_FLAG);

/**
 * How far a `--hilo` run goes (`--hasta=<stage>`), to measure each stage apart (`--etapas`). Each
 * one adds to the previous: `filas` only builds them in the process; `hilo` also starts the threads
 * without sending them anything heavy; `copia` sends them the rows and the thread answers without
 * applying the shape; `motor` applies it and answers only how many rows came out; `salida` also
 * returns the rows, as in the app (without the flag, it is this one).
 */
const STAGES = ["filas", "hilo", "copia", "motor", "salida"] as const;
type Stage = (typeof STAGES)[number];
const untilText = flagText(UNTIL_FLAG);
const until: Stage | undefined = STAGES.find((stage) => stage === untilText);
if (untilText !== undefined && until === undefined) {
  throw new Error(`${UNTIL_FLAG}${untilText}: use ${STAGES.join(", ")}`);
}
/**
 * What is taken from the worst case (`--variante=<name>`), to see which part of the engine weighs:
 * the whole worst case, without `producto` (the long text) in the groups or in the order, with a
 * single measure and a single share, or with its 50 measures and without shares. `sin-forma` and
 * `orden-por-dos-textos` run instead those two cases of the list, those that return the whole
 * 100,000 rows: to see if the output weighs more than the engine. `textos-distintos` is the whole
 * worst case with a different `producto` in each row: the dictionary of the column table saves
 * nothing, so it measures what the table weighs when its texts do not repeat (ADR 0189).
 */
const VARIANTS = [
  "completo",
  "sin-producto",
  "una-medida",
  "sin-participaciones",
  "sin-forma",
  "orden-por-dos-textos",
  "textos-distintos",
] as const;
type Variant = (typeof VARIANTS)[number];
const variantText = flagText(VARIANT_FLAG);
const variant: Variant | undefined = VARIANTS.find((name) => name === variantText);
if (variantText !== undefined && variant === undefined) {
  throw new Error(`${VARIANT_FLAG}${variantText}: use ${VARIANTS.join(", ")}`);
}
const timezone: string | undefined = isMainThread ? args[0] : workerData?.timezone;
if (timezone === undefined) throw new Error("usage: shape-measure.ts <timezone> [rows] [--hilo]");
/** The zone, already checked. */
const ZONE: string = timezone;
const ROWS = Number(args[1] ?? "100000");
const RUNS = 5;
const DAY_MS = 86_400_000;

const columns = (
  [
    ["tienda", "text"],
    ["producto", "text"],
    ["fecha", "date"],
    ["momento", "datetime"],
    ["monto", "decimal"],
    ["unidades", "integer"],
    ["peso", "float"],
    ["cliente", "integer"],
  ] as [string, CommonType][]
).map(([name, type]) => ({ name, type }));

/**
 * Each text is its own, like those a source or the cache delivers (each decoded apart): a text
 * built with `${PAD}` would share the padding between all the rows and the process would measure
 * less than what it takes up (the fourth round of ADR 0175 found it).
 */
const own = (text: string): string => Buffer.from(text, "latin1").toString("latin1");

/**
 * How the rows are built (`--generador=<json|guion>`). `json`, the usual one since the second round: the rows
 * are read with `JSON.parse` from a buffer with their JSON, as the result cache reads them
 * (`result-cache.ts`: the file, `toString` and `JSON.parse`). `guion`, the former: each row built in the
 * process, each long text passed through a `Buffer` (`own`). The former leaves on the heap what is left over
 * from building them and from the small `Buffer`s: it measures more than what it weighs in the app.
 */
const GENERATORS = ["json", "guion"] as const;
const generatorText = flagText(GENERATOR_FLAG);
const generator = GENERATORS.find((name) => name === generatorText) ?? "json";
if (generatorText !== undefined && generator !== generatorText) {
  throw new Error(`${GENERATOR_FLAG}${generatorText}: use ${GENERATORS.join(", ")}`);
}

/**
 * How the rows travel to the thread (`--viaje=<tabla|filas>`). `tabla`, as in the app since the
 * second round: the process turns them into a table by columns (`packRows`), releases the rows, and
 * each thread receives a transferred copy of the buffer, which it releases on finishing. `filas`,
 * as before: the rows themselves, with the structured clone. The waiting requests (`--cola`) hold
 * the same. `directo` is what the app does not do: the table arrives already built, as if the rows
 * were read from the file straight into columns (ADR 0189, «For the tasks that follow»). It is
 * built before starting to measure, and what the table takes up is added by hand to what the shapes
 * add (it is outside the heap: they are its bytes). It is the least that path would add: it does
 * not count what reading the file would spend.
 */
const TRAVELS = ["tabla", "filas", "directo"] as const;
const travelText = flagText(TRAVEL_FLAG);
const travel = TRAVELS.find((name) => name === travelText) ?? "tabla";
if (travelText !== undefined && travel !== travelText) {
  throw new Error(`${TRAVEL_FLAG}${travelText}: use ${TRAVELS.join(", ")}`);
}

/** The last JSON buffer that was read, in bytes: what the rows weigh in JSON. */
let lastJsonBytes = 0;

/**
 * The rows of `scriptRows`, read as the result cache reads them: their compressed JSON (the file)
 * is decompressed, turned into text and read whole with `JSON.parse`. Each text comes out its own.
 */
function parsedRows(count: number, first: number): Row[] {
  return rowsOfFile(packedRows(count, first));
}

/** The rows of a cache file (`packedRows`). */
function rowsOfFile(packed: Buffer): Row[] {
  // Like `result-cache.ts`: it decompresses the file, turns it into text and reads it whole.
  const rows: unknown = JSON.parse(gunzipSync(packed).toString("utf8"));
  if (!Array.isArray(rows)) throw new Error("The rows did not parse as a list");
  return rows;
}

/**
 * The cache file with those rows: its JSON, compressed. What is used to build it does not stay
 * alive.
 */
function packedRows(count: number, first: number): Buffer {
  const rowText = (at: number) =>
    `${at === 0 ? "" : ","}${JSON.stringify(scriptRow(first + at, false))}`;
  // Two passes: the first counts the bytes, that way the JSON is a single buffer of its size.
  let bytes = 2;
  for (let at = 0; at < count; at += 1) bytes += Buffer.byteLength(rowText(at));
  const file = Buffer.allocUnsafe(bytes);
  let used = file.write("[");
  for (let at = 0; at < count; at += 1) used += file.write(rowText(at), used);
  used += file.write("]", used);
  if (used !== bytes) throw new Error("The rows file is not the size it was counted");
  lastJsonBytes = bytes;
  return gzipSync(file);
}

const buildRows = (count: number = ROWS, first = 0): Row[] =>
  generator === "json" ? parsedRows(count, first) : scriptRows(count, first);

const scriptRows = (count: number, first: number): Row[] =>
  Array.from({ length: count }, (_, at) => scriptRow(first + at, true));

/** The product number of row `i`: one of 5,000, or one per row with `textos-distintos`. */
const product = (i: number, mixed: number): number =>
  variant === "textos-distintos" ? i : mixed % 5000;

/** Row `i` of the fake table. `owned` passes the long text through a `Buffer`, as before. */
function scriptRow(i: number, owned: boolean): Row {
  {
    const mixed = (i * 7919) % 100_003;
    const moment = new Date(Date.UTC(2025, 0, 1) + (mixed % 365) * DAY_MS + i * 1000)
      .toISOString()
      .replace(".000", "");
    return [
      `Tienda ${mixed % 200}`,
      PAD.length === 0 || !owned
        ? `Producto ${product(i, mixed)}${PAD}`
        : own(`Producto ${product(i, mixed)}${PAD}`),
      moment.slice(0, 10),
      moment,
      `${mixed}.${String(i % 100).padStart(2, "0")}`,
      mixed % 17,
      mixed / 1000,
      mixed % 30_000,
    ];
  }
}
const context = { timezone, locale: "es", variables: {} };

const sum = (name: string, field: string) => ({ name, agg: "sum" as const, field });

/**
 * The most the schema lets be named in a shape, close to the worst case (review of task 6): one
 * group per row, and 50 shares, each an exact division per row. The variants take a part off, to
 * see how much each weighs (`--variante`, `--etapas`).
 */
function worstCase(variant: Variant): [string, PageShape, string[]] {
  const textInGroups = variant !== "sin-producto";
  const measures = variant === "una-medida" ? 1 : 50;
  const shares = variant === "sin-participaciones" ? 0 : measures;
  return [
    variant === "completo"
      ? "peor caso: 50 filtros por día, un grupo por fila, 50 distintos y 50 participaciones"
      : `peor caso, ${variant}`,
    {
      filters: Array.from({ length: 50 }, (_, i) => ({
        field: "momento",
        op: "gte" as const,
        value: { kind: "value" as const, value: i % 2 === 0 ? "2020-01-01" : "2020-01-02" },
      })),
      groupBy: textInGroups ? ["momento", "tienda", "producto"] : ["momento", "tienda"],
      measures: Array.from({ length: measures }, (_, i) => ({
        name: `m${i}`,
        agg: "count_distinct" as const,
        field: "cliente",
      })),
      ...(shares === 0
        ? {}
        : {
            calculated: Array.from({ length: shares }, (_, i) => ({
              name: `s${i}`,
              op: "share" as const,
              field: `m${i}`,
            })),
          }),
      sort: [
        { field: "tienda", direction: "desc" },
        ...(textInGroups ? [{ field: "producto", direction: "desc" as const }] : []),
        { field: "m0", direction: "asc" },
      ],
      limit: { count: 100_000, rest: true },
    },
    shares === 0 ? ["tienda", "m0"] : ["tienda", "m0", "s0"],
  ];
}
const CASES: [string, PageShape | undefined, string[]][] = [
  ["sin forma", undefined, columns.map((c) => c.name)],
  [
    "total: suma, promedio y distintos",
    {
      measures: [
        sum("v", "monto"),
        { name: "p", agg: "avg", field: "monto" },
        { name: "c", agg: "count_distinct", field: "cliente" },
      ],
    },
    ["v", "p", "c"],
  ],
  [
    "200 grupos, orden y 10 primeros con resto",
    {
      groupBy: ["tienda"],
      measures: [sum("v", "monto"), { name: "c", agg: "count_distinct", field: "cliente" }],
      calculated: [
        { name: "s", op: "share", field: "v" },
        { name: "a", op: "cumulative", field: "v" },
      ],
      sort: [{ field: "v", direction: "desc" }],
      limit: { count: 10, rest: true },
    },
    ["tienda", "v", "c", "s", "a"],
  ],
  [
    "un grupo por fila",
    {
      groupBy: ["momento"],
      measures: [sum("v", "monto"), sum("u", "unidades")],
      calculated: [{ name: "r", op: "ratio", numerator: "v", denominator: "u" }],
      sort: [{ field: "r", direction: "desc" }],
    },
    ["momento", "v", "u", "r"],
  ],
  [
    "orden por dos textos",
    {
      sort: [
        { field: "producto", direction: "asc" },
        { field: "tienda", direction: "desc" },
      ],
    },
    columns.map((c) => c.name),
  ],
  [
    "filtro por día sobre instantes",
    {
      filters: [
        {
          field: "momento",
          op: "between",
          value: { kind: "value", value: ["2025-03-01", "2025-06-30"] },
        },
      ],
      measures: [sum("v", "monto")],
    },
    ["v"],
  ],
  [
    "50 filtros decimales que pasan todo",
    {
      filters: Array.from({ length: 50 }, () => ({
        field: "monto",
        op: "gte" as const,
        value: { kind: "value" as const, value: 0 },
      })),
      measures: [sum("v", "monto")],
    },
    ["v"],
  ],
  [
    "50 sumas decimales por 200 grupos",
    {
      groupBy: ["tienda"],
      measures: Array.from({ length: 50 }, (_, i) => sum(`m${i}`, "monto")),
    },
    ["tienda", "m0", "m49"],
  ],
  [
    "50 conteos distintos de texto",
    {
      measures: Array.from({ length: 50 }, (_, i) => ({
        name: `m${i}`,
        agg: "count_distinct" as const,
        field: "producto",
      })),
    },
    ["m0", "m49"],
  ],
  worstCase("completo"),
];

/** The case that runs in the thread with `--variante`. */
function caseOf(chosen: Variant): [string, PageShape | undefined, string[]] {
  const named = {
    "sin-forma": "sin forma",
    "orden-por-dos-textos": "orden por dos textos",
  } as const;
  if (chosen === "sin-forma" || chosen === "orden-por-dos-textos") {
    const found = CASES.find(([name]) => name === named[chosen]);
    if (found === undefined) throw new Error(`The case ${chosen} is missing`);
    return found;
  }
  return worstCase(chosen);
}

const write = (line: string) => process.stdout.write(`${line}\n`);
const slotsOf = (fields: string[]): Record<string, ShapeFieldRef[]> => ({ campos: fields });

/** The most a 10 ms timer may wait while the shape runs in its thread. */
const TIMER_LATE_MAX_MS = 150;
/**
 * The memory the shapes may add to the process, in MiB: that of the app at the size
 * (`SIZE_MACHINES`) minus what the app server takes up without shapes (`APP_SERVER_MEMORY_MB`). It
 * is compared with what this process goes up since before building the rows: the rows, their copy
 * in each thread, the thread itself, the engine and the response back, which is what the app adds
 * because of the shapes. What was before (Node, the loader, the engine already imported) the server
 * already counts.
 */
const RSS_BUDGET_MB = MACHINE.appMemoryMb - APP_SERVER_MEMORY_MB;

/** The bytes of the rows in JSON, row by row: a single 50 MiB text would raise the measured memory. */
const jsonMbOf = (rows: Row[]): number =>
  (generator === "json"
    ? lastJsonBytes
    : rows.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row)) + 1, 1)) /
  1024 /
  1024;

async function inline(): Promise<void> {
  const rows = buildRows();
  const input = { columns, rows, truncated: false };
  write(`filas: ${ROWS}; JSON de las filas: ${jsonMbOf(rows).toFixed(1)} MiB`);
  write(
    `zona: ${timezone}; node ${process.version}; ${RUNS} corridas por caso; mediana y máxima en ms`,
  );
  for (const [name, shape, fields] of CASES) {
    const times: number[] = [];
    let out = 0;
    for (let run = 0; run < RUNS; run += 1) {
      const start = process.hrtime.bigint();
      out = shapeResult(input, { shape, slots: slotsOf(fields) }, context).rows.length;
      times.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
    times.sort((a, b) => a - b);
    write(
      `${name}: ${times[Math.floor(RUNS / 2)]?.toFixed(0)} / ${times[RUNS - 1]?.toFixed(0)} ms (${out} filas de salida)`,
    );
  }
}

/** The line the memory test reads (`shape-measure.test.ts`). */
const SUMMARY_PREFIX = "medida: ";

/** What the script leaves in its last line, for the test. */
interface ThreadSummary {
  readonly threads: number;
  readonly memoryMb: number;
  /** What the shapes added to the process, in MiB (since before building the rows). */
  readonly rssMb: number;
  /** The most the whole process got to have, in MiB. */
  readonly peakMb: number;
  readonly budgetMb: number;
  /**
   * How many threads ended because of their memory cap (the shape did not fit: error of that
   * shape).
   */
  readonly outOfMemory: number;
  /** How many threads failed for something else. */
  readonly crashed: number;
  readonly timerLateMs: number;
  /** What the rows in the process weigh, according to `resultMemoryBytes`, in MiB. */
  readonly rowsWeightMb: number;
  /** The cap of those rows (`--cola`), or `null` if only those of the worst case are there. */
  readonly queueMb: number | null;
  /** The bytes of the worst case rows in JSON, in MiB. */
  readonly jsonMb: number;
  /** The most the process heap reserved (without the threads), in MiB. */
  readonly heapMb: number;
  /** The most the process had outside the heap (buffers, the clone that travels), in MiB. */
  readonly outsideMb: number;
  /** What the thread heap had reserved on finishing, in MiB (the largest of the threads). */
  readonly threadHeapMb: number;
  /**
   * What the table that reaches each thread takes up, in MiB: it is outside its heap (a transferred
   * `ArrayBuffer`) and the thread cap does not count it. 0 with `--viaje=filas`: its clone is on the
   * heap.
   */
  readonly tableMb: number;
  /** How long the engine took in the thread, in ms (the largest of the threads). */
  readonly motorMs: number;
}

const MIB = 1024 * 1024;

/**
 * Other rows waiting, until with `weight` (those of the worst case) they weigh `QUEUE_MB`: batches of
 * a thousand rows of the same table, each with its own texts (with `textos-distintos`, also different
 * from those of the other batches). It returns the batches (they stay in the process until the end,
 * like those of the waiting requests) and what all of them weigh.
 */
async function fillQueue(weight: number): Promise<{
  readonly waiting: (Row[] | PackedRows)[];
  readonly rows: number;
  readonly weight: number;
}> {
  const waiting: (Row[] | PackedRows)[] = [];
  if (QUEUE_MB === undefined) return { waiting, rows: 0, weight };
  let total = weight;
  let count = 0;
  for (let batch = 1; ; batch += 1) {
    const rows = buildRows(1000, batch * ROWS);
    const rowsBytes = resultMemoryBytes({ rows });
    // As in the pool: a waiting request holds its table, and weighs what `packedWeight` says.
    const packed = travel !== "filas" ? packRows({ columns, rows, truncated: false }) : undefined;
    const more = packed === undefined ? rowsBytes : packedWeight(packed, rowsBytes);
    if (total + more > QUEUE_MB * MIB) break;
    waiting.push(packed ?? rows);
    count += rows.length;
    total += more;
    // Each batch yields the turn: the timer is already running and measures what blocks the app,
    // not this.
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { waiting, rows: count, weight: total };
}

/** The worst case rows, read as in the app, and what they left on the heap on reading them. */
function readWorst(packed: Buffer | undefined) {
  const startHeap = process.memoryUsage().heapUsed;
  const rows = packed === undefined ? buildRows() : rowsOfFile(packed);
  const heapMb = (process.memoryUsage().heapUsed - startHeap) / MIB;
  return { rows, heapMb, jsonMb: jsonMbOf(rows) };
}

/**
 * The worst case table as it would arrive if the rows were read straight into columns
 * (`--viaje=directo`): it is built from the read rows, which are released afterwards, and with it
 * go what its rows weighed and its MiB of JSON.
 */
function arrivedTable(packed: Buffer | undefined) {
  const rows = packed === undefined ? buildRows() : rowsOfFile(packed);
  const input = { columns, rows, truncated: false };
  return { table: packRows(input), rowsBytes: resultMemoryBytes(input), jsonMb: jsonMbOf(rows) };
}

/**
 * What the process does with the worst case rows before sending them, like `ShapeRunner.run`: it
 * weighs them and builds the table in batches that yield the turn (`packRowsInTurns`), while the
 * timer is already measuring. It returns their weight, how long each part took and what travels (the
 * table, or the rows with `--viaje=filas`). The rows do not leave here when the table travels: the
 * process releases them.
 */
async function packWorst(rows: Row[]) {
  const input = { columns, rows, truncated: false };
  const weighStart = performance.now();
  const rowsBytes = resultMemoryBytes(input);
  const weighMs = performance.now() - weighStart;
  if (travel === "filas") {
    return { weighMs, packMs: 0, weight: rowsBytes, table: undefined, input };
  }
  const packStart = performance.now();
  const table = await packRowsInTurns(input);
  const packMs = performance.now() - packStart;
  const weight = packedWeight(table, rowsBytes);
  return { weighMs, packMs, weight, table, input: undefined };
}

/**
 * The worst case in a separate thread (or in several at once), with the memory cap of the size,
 * while a 10 ms timer measures how long the process thread waits (ADR 0175). Each thread returns its
 * result to the process, as in the app. It exits with an error if a thread fails, if the timer waits
 * more than `TIMER_LATE_MAX_MS` or if the process passes `RSS_BUDGET_MB`.
 */
async function inThreadWorst(): Promise<void> {
  // The cache file is already in the process before reading it, as in the app.
  const packed = generator === "json" ? packedRows(ROWS, 0) : undefined;
  // What was left from building the file is not the app's: it is cleaned before starting to measure.
  // With `--viaje=directo`, the table arrives built: it is built here, with the rows that are
  // released before starting to measure.
  const arrived = travel === "directo" ? arrivedTable(packed) : undefined;
  // What the table that arrived takes up: it is already in the memory from before measuring, and is
  // added by hand.
  const arrivedMb = arrived === undefined ? 0 : arrived.table.buffer.byteLength / MIB;
  if (packed !== undefined || arrived !== undefined) collector()();
  const startRss = process.memoryUsage.rss();
  const read = arrived === undefined ? readWorst(packed) : { rows: [], heapMb: 0, ...arrived };
  const { heapMb, jsonMb } = read;
  // From here the timer measures: what blocks the process to weigh the rows and build their table
  // also counts. Reading the rows (the cache's `JSON.parse`) is not of the shapes.
  let last = performance.now();
  let latest = 0;
  let ticks = 0;
  let rssMost = process.memoryUsage.rss();
  let heapMost = 0;
  let outsideMost = 0;
  const timer = setInterval(() => {
    const usage = process.memoryUsage();
    heapMost = Math.max(heapMost, usage.heapTotal);
    outsideMost = Math.max(outsideMost, usage.external);
    const now = performance.now();
    latest = Math.max(latest, now - last - 10);
    last = now;
    ticks += 1;
    rssMost = Math.max(rssMost, process.memoryUsage.rss());
  }, 10);
  const { weighMs, packMs, weight, table, input } =
    arrived === undefined
      ? await packWorst(read.rows)
      : {
          weighMs: 0,
          packMs: 0,
          weight: packedWeight(arrived.table, arrived.rowsBytes),
          table: arrived.table,
          input: undefined,
        };
  // What the travelling table takes up: after releasing it, its buffer is left empty.
  const tableMb = table === undefined ? 0 : table.buffer.byteLength / MIB;
  // The rows, if the table travels, are no longer held by anyone (as in `ShapeRunner.run`).
  read.rows = [];
  write(
    `filas: ${ROWS}; JSON de las filas: ${jsonMb.toFixed(1)} MiB; generador ${generator}; viajan como ${travel}${variant === "textos-distintos" ? "; textos distintos" : ""}`,
  );
  write(
    `peso del pedido: ${(weight / MIB).toFixed(1)} MiB; pesar las filas tardó ${weighMs.toFixed(0)} ms${table === undefined ? "" : `, armar la tabla ${packMs.toFixed(0)} ms por tandas (${(table.buffer.byteLength / MIB).toFixed(1)} MiB)`}; en el montón, con lo que sobró al armarlas: ${heapMb.toFixed(1)} MiB`,
  );
  if (QUEUE_MB !== undefined && weight > QUEUE_MB * MIB) {
    throw new Error(`The worst case weighs more than --cola (${QUEUE_MB} MiB): it would not run`);
  }
  const queue = await fillQueue(weight);
  if (QUEUE_MB !== undefined) {
    write(
      `cola: ${queue.waiting.length} tandas de 1000 filas esperando; las filas del proceso pesan ${(queue.weight / MIB).toFixed(1)} MiB (tope ${QUEUE_MB} MiB)`,
    );
  }
  write(
    `zona: ${timezone}; node ${process.version}; talla ${size ?? "small"}; ${THREADS} hilo(s), tope de cada uno: ${THREAD_MEMORY_MB} MiB`,
  );
  const stage: Stage = until ?? "salida";
  const workers =
    stage === "filas"
      ? []
      : Array.from(
          { length: THREADS },
          () =>
            new Worker(new URL(import.meta.url), {
              workerData: {
                timezone: ZONE,
                stage,
                variant: variant ?? "completo",
              } satisfies WorkerSetup,
              resourceLimits: { maxOldGenerationSizeMb: THREAD_MEMORY_MB },
            }),
        );
  type Outcome =
    | ({ readonly ok: true } & WorkerReply)
    | { readonly ok: false; readonly memory: boolean; readonly message: string };
  const outcomes = workers.map(
    (worker) =>
      new Promise<Outcome>((resolve) => {
        worker.once("message", (value: WorkerReply) => resolve({ ok: true, ...value }));
        worker.once("error", (error: Error) =>
          resolve({
            ok: false,
            memory: Reflect.get(error, "code") === "ERR_WORKER_OUT_OF_MEMORY",
            message: error.message,
          }),
        );
      }),
  );
  const copyStart = performance.now();
  // In the `hilo` stage the thread receives something empty. The table travels as in the pool: one
  // transferred copy per thread, which the thread releases on finishing.
  for (const worker of workers) {
    if (stage === "hilo") worker.postMessage(null);
    else if (table === undefined) worker.postMessage({ input });
    else {
      const turn = copyForTurn(table);
      worker.postMessage({ table: turn.packed }, [turn.transfer]);
    }
  }
  const copyMs = performance.now() - copyStart;
  const started = performance.now();
  // The responses stay in the process until the end, as the app has them when answering.
  const done = await Promise.all(outcomes);
  const total = performance.now() - started;
  // The waiting rows stay in the process until here.
  const waitingRows = queue.waiting.length === 0 ? 0 : queue.rows;
  clearInterval(timer);
  await Promise.all(workers.map((worker) => worker.terminate()));
  // The process table lives until the request ends, like that of the pool (`release`).
  if (table !== undefined) releasePacked(table);
  for (const outcome of done) {
    write(
      outcome.ok
        ? `peor caso en el hilo, hasta ${stage}: ${outcome.ms.toFixed(0)} ms de motor (${outcome.count} filas de salida, ${outcome.rows.length} devueltas)`
        : `el hilo falló${outcome.memory ? " por su tope de memoria" : ""}: ${outcome.message}`,
    );
  }
  write(`todo, con la respuesta: ${total.toFixed(0)} ms`);
  write(`copiar ${ROWS} filas a ${THREADS} hilo(s): ${copyMs.toFixed(0)} ms`);
  if (QUEUE_MB !== undefined) write(`filas que esperaron mientras tanto: ${waitingRows}`);
  write(
    `temporizador de 10 ms: ${ticks} disparos; lo más que esperó de más: ${latest.toFixed(0)} ms (tope ${TIMER_LATE_MAX_MS} ms)`,
  );
  // `maxRSS` is the most the whole process got to have, with its threads, in KiB.
  const peakMb = Math.max(rssMost / 1024 / 1024, process.resourceUsage().maxRSS / 1024);
  const startMb = startRss / 1024 / 1024;
  const rssMb = peakMb - startMb + arrivedMb;
  write(
    `memoria residente máxima del proceso: ${peakMb.toFixed(0)} MiB; antes de las filas, ${startMb.toFixed(0)} MiB; las formas sumaron ${rssMb.toFixed(0)} MiB (presupuesto: ${RSS_BUDGET_MB} MiB, los ${MACHINE.appMemoryMb} de la app menos ${APP_SERVER_MEMORY_MB} del servidor)`,
  );
  const failed = done.filter((outcome) => !outcome.ok);
  const summary: ThreadSummary = {
    threads: THREADS,
    memoryMb: THREAD_MEMORY_MB,
    rssMb: Math.ceil(rssMb),
    peakMb: Math.ceil(peakMb),
    budgetMb: RSS_BUDGET_MB,
    outOfMemory: failed.filter((outcome) => !outcome.ok && outcome.memory).length,
    crashed: failed.filter((outcome) => !outcome.ok && !outcome.memory).length,
    timerLateMs: Math.ceil(latest),
    rowsWeightMb: Math.ceil(queue.weight / MIB),
    queueMb: QUEUE_MB ?? null,
    jsonMb: Math.round(jsonMb * 10) / 10,
    heapMb: Math.ceil(heapMost / MIB),
    outsideMb: Math.ceil(outsideMost / MIB),
    threadHeapMb: Math.ceil(
      Math.max(0, ...done.map((outcome) => (outcome.ok ? outcome.heapMb : 0))),
    ),
    motorMs: Math.ceil(Math.max(0, ...done.map((outcome) => (outcome.ok ? outcome.ms : 0)))),
    tableMb: Math.round(tableMb * 10) / 10,
  };
  if (rssMb > RSS_BUDGET_MB) write("pasa el presupuesto de la talla");
  if (failed.length > 0 || latest > TIMER_LATE_MAX_MS || rssMb > RSS_BUDGET_MB) {
    process.exitCode = 1;
  }
  write(`${SUMMARY_PREFIX}${JSON.stringify(summary)}`);
}

const isSummary = (value: unknown): value is ThreadSummary =>
  typeof value === "object" &&
  value !== null &&
  [
    "rssMb",
    "peakMb",
    "outOfMemory",
    "crashed",
    "jsonMb",
    "heapMb",
    "outsideMb",
    "threadHeapMb",
    "tableMb",
  ].every((key) => typeof Reflect.get(value, key) === "number");

/**
 * A `--hilo` run in a separate process, with the same flags as this one plus `extra`: the maximum
 * resident memory is for the whole life of the process, so each stage needs its own.
 */
function runApart(extra: readonly string[]): ThreadSummary {
  const passed = process.argv.slice(2).filter((arg) => arg !== STAGES_FLAG);
  const run = spawnSync(
    process.execPath,
    [...process.execArgv, fileURLToPath(import.meta.url), ...passed, THREAD_FLAG, ...extra],
    // Its own cap cuts it: the whole worst case takes about 3 s.
    { encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 120_000 },
  );
  const line = run.stdout
    .split("\n")
    .reverse()
    .find((text) => text.startsWith(SUMMARY_PREFIX));
  const summary: unknown =
    line === undefined ? undefined : JSON.parse(line.slice(SUMMARY_PREFIX.length));
  if (!isSummary(summary)) {
    throw new Error(
      `The run ${extra.join(" ")} did not finish (${run.status}): ${run.stderr.slice(-2000)}`,
    );
  }
  return summary;
}

/**
 * The garbage collector, to measure what stays alive. A measured run only calls it before starting
 * to measure, to clean up what building the cache file left.
 */
function collector(): () => void {
  setFlagsFromString("--expose-gc");
  const gc: unknown = runInNewContext("gc");
  if (typeof gc !== "function") throw new Error("The garbage collector is not exposed");
  return () => {
    Reflect.apply(gc, undefined, []);
  };
}

/**
 * How much each stage weighs: a separate run per stage, each with the previous one, and the
 * difference is what that stage adds. Then, in this same process and with the collector at hand,
 * what explains each one: what the rows, their copy and the output take up alive, and the bytes of
 * the clone that travels. Last, the variants of the worst case up to `motor` and the smallest thread
 * cap with which the worst case still fits.
 */
async function stagesApart(): Promise<void> {
  /** Runs per stage: the memory changes from one to another according to when V8 cleans. */
  const REPEATS = 3;
  const median = (values: number[]): number =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
  const measured = STAGES.map((stage) => ({
    stage,
    runs: Array.from({ length: REPEATS }, () => runApart([`${UNTIL_FLAG}${stage}`])),
  }));
  const jsonMb = measured[0]?.runs[0]?.jsonMb ?? 0;
  write(
    `filas: ${ROWS}; JSON de las filas: ${jsonMb.toFixed(1)} MiB; talla ${size ?? "small"}; tope del hilo ${THREAD_MEMORY_MB} MiB; ${REPEATS} corridas por etapa, mediana y rango`,
  );
  let before = 0;
  for (const { stage, runs } of measured) {
    if (runs.some((run) => run.outOfMemory + run.crashed > 0)) write(`  ${stage}: un hilo falló`);
    const rss = runs.map((run) => run.rssMb);
    const middle = median(rss);
    write(
      `etapa ${stage}: el proceso suma ${middle} MiB (${Math.min(...rss)} a ${Math.max(...rss)}; ${(middle / jsonMb).toFixed(1)} por byte de filas); la etapa, ${middle - before} MiB (${((middle - before) / jsonMb).toFixed(1)} por byte); montón del proceso ${median(runs.map((run) => run.heapMb))} MiB, fuera del montón ${median(runs.map((run) => run.outsideMb))} MiB, montón del hilo ${median(runs.map((run) => run.threadHeapMb))} MiB; motor ${median(runs.map((run) => run.motorMs))} ms`,
    );
    before = middle;
  }

  const gc = collector();
  const live = (): number => {
    gc();
    return process.memoryUsage().heapUsed / MIB;
  };
  const empty = live();
  const rows = buildRows();
  const input = { columns, rows, truncated: false };
  const withRows = live();
  const [, shape, fields] = caseOf(variant ?? "completo");
  const request = { shape, slots: slotsOf(fields) };
  const startOutside = process.memoryUsage().arrayBuffers;
  let travels: string;
  let output: readonly unknown[];
  let withCopy: number;
  if (travel === "filas") {
    // What travelled before: the structured clone of the rows, and its copy in the thread.
    const message = serialize(input);
    const copy: unknown = deserialize(message);
    withCopy = live();
    travels = `el clon que viaja ${(message.byteLength / MIB).toFixed(1)} MiB; su copia en el montón ${(withCopy - withRows).toFixed(1)} MiB`;
    output = shapeResult(input, request, context).rows;
    if (copy === null) write("la copia salió vacía");
  } else {
    // What travels now: the table (outside the heap) and, in each stretch, its transferred copy.
    const table = packRows(input);
    const turn = copyForTurn(table);
    const outsideMb = (process.memoryUsage().arrayBuffers - startOutside) / MIB;
    withCopy = live();
    travels = `la tabla ${(table.buffer.byteLength / MIB).toFixed(1)} MiB fuera del montón (con la copia de un tramo, ${outsideMb.toFixed(1)}), ${table.others.length} valores aparte; lo que deja armarla en el montón ${(withCopy - withRows).toFixed(1)} MiB`;
    output = shapePacked(turn.packed, request, context).rows;
    releasePacked(turn.packed);
    releasePacked(table);
  }
  const withOutput = live();
  const back = serialize(output).byteLength;
  write(
    `vivo en el montón: las filas ${(withRows - empty).toFixed(1)} MiB; ${travels}; la salida (${output.length} filas) ${(withOutput - withCopy).toFixed(1)} MiB y su clon ${(back / MIB).toFixed(1)} MiB`,
  );

  for (const name of VARIANTS) {
    const summary = runApart([`${UNTIL_FLAG}salida`, `${VARIANT_FLAG}${name}`]);
    write(
      `variante ${name}, con la salida: el proceso suma ${summary.rssMb} MiB (${(summary.rssMb / jsonMb).toFixed(1)} por byte); montón del hilo ${summary.threadHeapMb} MiB; motor ${summary.motorMs} ms${summary.outOfMemory > 0 ? " (no cupo en el hilo)" : ""}`,
    );
  }

  // The smallest thread cap with which the worst case fits, in steps of 8 MiB: what the thread
  // needs alive, with the rows copied, what the engine builds and the output.
  let fits = THREAD_MEMORY_MB;
  let fails = 8;
  while (fits - fails > 8) {
    const middle = Math.round((fits + fails) / 16) * 8;
    const summary = runApart([`${UNTIL_FLAG}salida`, `${MEMORY_FLAG}${middle}`]);
    if (summary.outOfMemory > 0) fails = middle;
    else fits = middle;
  }
  write(`tope de hilo más chico con el que cabe el peor caso: ${fits} MiB (con ${fails}, no cabe)`);
  // What a tight cap costs: the engine cleans more often.
  const tight = runApart([`${UNTIL_FLAG}salida`, `${MEMORY_FLAG}${fits + 64}`]);
  write(
    `con tope ${fits + 64} MiB: el proceso suma ${tight.rssMb} MiB (${(tight.rssMb / jsonMb).toFixed(1)} por byte); motor ${tight.motorMs} ms${tight.outOfMemory > 0 ? " (no cupo)" : ""}`,
  );
}

/** What the process tells each thread on starting it. */
interface WorkerSetup {
  readonly timezone: string;
  readonly stage: Stage;
  readonly variant: Variant;
}

/** What the thread returns: the output rows, except before the `salida` stage. */
interface WorkerReply {
  readonly ms: number;
  /**
   * What the thread heap had reserved on finishing, in MiB. In the `copia` stage, only what it grew
   * since the thread loaded its code.
   */
  readonly heapMb: number;
  readonly count: number;
  readonly rows: unknown[];
}

const isPacked = (value: unknown): value is PackedRows =>
  typeof value === "object" &&
  value !== null &&
  "buffer" in value &&
  value.buffer instanceof ArrayBuffer;
const isRowsInput = (value: unknown): value is Parameters<typeof shapeResult>[0] =>
  typeof value === "object" && value !== null && "rows" in value && Array.isArray(value.rows);

const setupOf = (value: unknown): WorkerSetup => {
  const stage = STAGES.find((name) => name === Reflect.get(Object(value), "stage"));
  const chosen = VARIANTS.find((name) => name === Reflect.get(Object(value), "variant"));
  if (stage === undefined || chosen === undefined) throw new Error("The worker setup is unknown");
  return { timezone: String(Reflect.get(Object(value), "timezone")), stage, variant: chosen };
};

if (!isMainThread) {
  const setup = setupOf(workerData);
  // Loading the code leaves the heap at 33 or 52 MiB: V8 doubles its young part in one jump, and a
  // little more code is enough to make it jump. That is not the copy.
  const loaded = getHeapStatistics().total_heap_size;
  parentPort?.once("message", (message: unknown) => {
    const table = Reflect.get(Object(message), "table");
    const rowsInput = Reflect.get(Object(message), "input");
    const packedIn = isPacked(table) ? table : undefined;
    const rowsIn = isRowsInput(rowsInput) ? rowsInput : undefined;
    try {
      if ((packedIn === undefined && rowsIn === undefined) || setup.stage === "copia") {
        const heapMb = Math.max(0, getHeapStatistics().total_heap_size - loaded) / MIB;
        parentPort?.postMessage({ ms: 0, heapMb, count: 0, rows: [] } satisfies WorkerReply);
        return;
      }
      const [, shape, fields] = caseOf(setup.variant);
      const request = { shape, slots: slotsOf(fields) };
      const start = performance.now();
      const { rows } =
        packedIn === undefined
          ? shapeResult(rowsIn ?? { columns, rows: [], truncated: false }, request, context)
          : shapePacked(packedIn, request, context);
      const ms = performance.now() - start;
      const heap = getHeapStatistics();
      parentPort?.postMessage({
        ms,
        heapMb: heap.total_heap_size / MIB,
        count: rows.length,
        rows: setup.stage === "motor" ? [] : [...rows],
      } satisfies WorkerReply);
    } finally {
      if (packedIn !== undefined) releasePacked(packedIn);
    }
  });
} else if (byStages) {
  await stagesApart();
} else if (inThread) {
  await inThreadWorst();
} else {
  await inline();
}
