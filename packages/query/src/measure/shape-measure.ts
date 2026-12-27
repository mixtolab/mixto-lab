/**
 * Cuánto tarda el motor de forma con un resultado grande (ADR 0160, «Costo, medido»). No es una
 * prueba: un tiempo depende de la máquina. Se corre a mano:
 *
 *   pnpm exec tsx packages/query/src/measure/shape-measure.ts <zona> [filas]
 *
 * La zona (IANA) es la del espacio de mentira: de ella depende el filtro por día.
 *
 *   pnpm exec tsx packages/query/src/measure/shape-measure.ts <zona> [filas] --hilo
 *
 * Con `--hilo` corre solo el peor caso en hilos aparte y mide cuánto espera de más un temporizador
 * de 10 ms en el hilo del proceso y cuánta memoria residente llega a tener el proceso entero (sus
 * hilos incluidos) y cuánto le sumaron las formas. `--talla=<small|medium|large>` toma de `SIZE_MACHINES` cuántos hilos corren a
 * la vez, el tope de memoria de cada uno y el presupuesto (sin ella, la chica). Sale con error si un
 * hilo falla, si el temporizador espera más de `TIMER_LATE_MAX_MS` o si el proceso pasa
 * `RSS_BUDGET_MB` con lo que sumaron las formas; la última línea (`medida: {…}`) la lee `shape-measure.test.ts`. `--hilos=<n>` y
 * `--memoria=<MiB>` cambian los de la talla para ver dónde deja de alcanzar, y `--relleno=<letras>`
 * ensancha `producto` para probar con un resultado de más bytes.
 *
 * `--cola` llena además la cola: mientras el peor caso corre, el proceso tiene otras filas que
 * esperan, hasta que las del peor caso y las que esperan pesan, según `resultMemoryBytes`, lo que la
 * talla deja a los pedidos en curso (`shapeRowsMb`). Es lo más que el grupo de hilos deja tener en
 * el proceso (ADR 0175, «Cuarta ronda»). `--cola=<MiB>` pide otro tope, para ver dónde deja de
 * alcanzar. La línea dice cuánto pesan las filas del peor caso según esa cuenta, cuánto ocupan de
 * verdad en el montón y cuánto tarda la cuenta.
 *
 * `--etapas` mide cuánto pesa cada etapa del peor caso por separado (ADR 0189): corre
 * una vez por etapa en un proceso aparte (`--hasta=<filas|hilo|copia|motor|salida>`), tres veces, y
 * la diferencia es la etapa. Después dice lo que queda vivo de cada una, corre las variantes del peor
 * caso (`--variante=<nombre>`) y busca el tope de hilo más chico con el que cabe.
 *
 * Los datos son inventados y salen de una cuenta fija. Por defecto, 100.000 filas, el tope de
 * filas de fábrica de un resultado (`QUERY_MAX_ROWS`).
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
/** Un número entero de una bandera; uno que no se entiende detiene la medida, no la cambia. */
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
/** La talla de la que salen los hilos, el tope de cada uno y el presupuesto (chica si no se dice). */
const MACHINE = SIZE_MACHINES[size ?? "small"];
/** Cuántos hilos corren el peor caso a la vez: los de la talla, salvo `--hilos`. */
const THREADS = wholeOf(THREADS_FLAG, MACHINE.shapeWorkers, 1);
/** El tope de memoria de cada hilo, en MiB: el de la talla, salvo `--memoria`. */
const THREAD_MEMORY_MB = wholeOf(MEMORY_FLAG, MACHINE.shapeWorkerMemoryMb, 1);
/** Letras de más en `producto`, para ver con un resultado más ancho (el tope es de bytes). */
const PAD = "x".repeat(wholeOf(PAD_FLAG, 0, 0));
/**
 * Lo que pesan a lo más las filas en el proceso, en MiB: el de la talla con `--cola`, otro con
 * `--cola=<MiB>`; sin la bandera, solo las del peor caso.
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
 * Hasta dónde llega una corrida `--hilo` (`--hasta=<etapa>`), para medir cada etapa por separado
 * (`--etapas`). Cada una suma la anterior: `filas` solo las arma en el proceso; `hilo`
 * arranca además los hilos sin mandarles nada pesado; `copia` les manda las filas y el hilo responde
 * sin aplicar la forma; `motor` la aplica y responde solo cuántas filas salieron; `salida` devuelve
 * además las filas, como en la app (sin la bandera, es esta).
 */
const STAGES = ["filas", "hilo", "copia", "motor", "salida"] as const;
type Stage = (typeof STAGES)[number];
const untilText = flagText(UNTIL_FLAG);
const until: Stage | undefined = STAGES.find((stage) => stage === untilText);
if (untilText !== undefined && until === undefined) {
  throw new Error(`${UNTIL_FLAG}${untilText}: use ${STAGES.join(", ")}`);
}
/**
 * Lo que se le quita al peor caso (`--variante=<nombre>`), para ver qué parte del motor pesa: el
 * peor caso entero, sin `producto` (el texto largo) en los grupos ni en el orden, con una sola
 * medida y una sola participación, o con sus 50 medidas y sin participaciones. `sin-forma` y
 * `orden-por-dos-textos` corren en cambio esos dos casos de la lista, los que devuelven las 100.000
 * filas enteras: para ver si la salida pesa más que el motor. `textos-distintos` es el peor caso
 * entero con un `producto` distinto en cada fila: el diccionario de la tabla por columnas no ahorra
 * nada, así que mide lo que pesa la tabla cuando sus textos no se repiten (ADR 0189).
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
/** La zona, ya revisada. */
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
 * Cada texto es suyo, como los que entrega una fuente o la caché (cada uno decodificado aparte): un
 * texto armado con `${PAD}` compartiría el relleno entre todas las filas y el proceso mediría menos
 * de lo que ocupa (lo encontró la cuarta ronda del ADR 0175).
 */
const own = (text: string): string => Buffer.from(text, "latin1").toString("latin1");

/**
 * Cómo se arman las filas (`--generador=<json|guion>`). `json`, el de siempre desde la segunda ronda: las filas se leen con `JSON.parse` de un búfer con su JSON, como las lee la caché
 * de resultados (`result-cache.ts`: el archivo, `toString` y `JSON.parse`). `guion`, el de antes: cada
 * fila armada en el proceso, cada texto largo pasado por un `Buffer` (`own`). El de antes deja en el
 * montón lo que sobra de armarlas y de los `Buffer` chicos: mide más de lo que pesa en la app.
 */
const GENERATORS = ["json", "guion"] as const;
const generatorText = flagText(GENERATOR_FLAG);
const generator = GENERATORS.find((name) => name === generatorText) ?? "json";
if (generatorText !== undefined && generator !== generatorText) {
  throw new Error(`${GENERATOR_FLAG}${generatorText}: use ${GENERATORS.join(", ")}`);
}

/**
 * Cómo viajan las filas al hilo (`--viaje=<tabla|filas>`). `tabla`, como en la app desde la segunda
 * ronda: el proceso las pasa a una tabla por columnas (`packRows`), suelta las filas,
 * y cada hilo recibe una copia del búfer transferida, que suelta al terminar. `filas`, como antes:
 * las filas mismas, con el clon estructurado. Los pedidos que esperan (`--cola`) guardan lo mismo.
 * `directo` es lo que no hace la app: la tabla llega ya armada, como si las filas se leyeran del
 * archivo directo a columnas (ADR 0189, «Para las tareas que siguen»). Se arma antes de empezar a
 * medir, y lo que ocupa la tabla se suma a mano a lo que suman las formas (está fuera del montón:
 * son sus bytes). Es lo menos que sumaría ese camino: no cuenta lo que gastara leer el archivo.
 */
const TRAVELS = ["tabla", "filas", "directo"] as const;
const travelText = flagText(TRAVEL_FLAG);
const travel = TRAVELS.find((name) => name === travelText) ?? "tabla";
if (travelText !== undefined && travel !== travelText) {
  throw new Error(`${TRAVEL_FLAG}${travelText}: use ${TRAVELS.join(", ")}`);
}

/** El último búfer de JSON que se leyó, en bytes: lo que pesan las filas en JSON. */
let lastJsonBytes = 0;

/**
 * Las filas de `scriptRows`, leídas como las lee la caché de resultados: su JSON comprimido (el
 * archivo) se descomprime, se pasa a texto y se lee entero con `JSON.parse`. Cada texto sale suyo.
 */
function parsedRows(count: number, first: number): Row[] {
  return rowsOfFile(packedRows(count, first));
}

/** Las filas de un archivo de la caché (`packedRows`). */
function rowsOfFile(packed: Buffer): Row[] {
  // Como `result-cache.ts`: descomprime el archivo, lo pasa a texto y lo lee entero.
  const rows: unknown = JSON.parse(gunzipSync(packed).toString("utf8"));
  if (!Array.isArray(rows)) throw new Error("The rows did not parse as a list");
  return rows;
}

/** El archivo de la caché con esas filas: su JSON, comprimido. Lo de armarlo no queda vivo. */
function packedRows(count: number, first: number): Buffer {
  const rowText = (at: number) =>
    `${at === 0 ? "" : ","}${JSON.stringify(scriptRow(first + at, false))}`;
  // Dos pasadas: la primera cuenta los bytes, así el JSON es un solo búfer de su tamaño.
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

/** El número del producto de la fila `i`: uno de 5.000, o uno por fila con `textos-distintos`. */
const product = (i: number, mixed: number): number =>
  variant === "textos-distintos" ? i : mixed % 5000;

/** La fila `i` de la tabla de mentira. `owned` pasa el texto largo por un `Buffer`, como antes. */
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
 * Lo más que el esquema deja nombrar en una forma, cerca del peor caso (revisión de la tarea 6): un
 * grupo por fila, y 50 participaciones, cada una una división exacta por fila. Las variantes le
 * quitan una parte, para ver cuánto pesa cada una (`--variante`, `--etapas`).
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

/** El caso que corre en el hilo con `--variante`. */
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

/** Lo más que un temporizador de 10 ms puede esperar mientras la forma corre en su hilo. */
const TIMER_LATE_MAX_MS = 150;
/**
 * La memoria que las formas pueden sumarle al proceso, en MiB: la de la app en la talla
 * (`SIZE_MACHINES`) menos lo que ocupa el servidor de la app sin formas (`APP_SERVER_MEMORY_MB`).
 * Se compara con lo que este proceso sube desde antes de armar las filas: las filas, su copia en
 * cada hilo, el hilo mismo, el motor y la respuesta de vuelta, que es lo que la app suma por las
 * formas. Lo de antes (Node, el cargador, el motor ya importado) ya lo cuenta el servidor.
 */
const RSS_BUDGET_MB = MACHINE.appMemoryMb - APP_SERVER_MEMORY_MB;

/** Los bytes de las filas en JSON, fila por fila: un solo texto de 50 MiB subiría la memoria medida. */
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

/** La línea que lee la prueba de memoria (`shape-measure.test.ts`). */
const SUMMARY_PREFIX = "medida: ";

/** Lo que el guion deja en su última línea, para la prueba. */
interface ThreadSummary {
  readonly threads: number;
  readonly memoryMb: number;
  /** Lo que las formas le sumaron al proceso, en MiB (desde antes de armar las filas). */
  readonly rssMb: number;
  /** Lo más que llegó a tener el proceso entero, en MiB. */
  readonly peakMb: number;
  readonly budgetMb: number;
  /** Cuántos hilos terminaron por su tope de memoria (la forma no cupo: error de esa forma). */
  readonly outOfMemory: number;
  /** Cuántos hilos fallaron por otra cosa. */
  readonly crashed: number;
  readonly timerLateMs: number;
  /** Lo que pesan las filas que hay en el proceso, según `resultMemoryBytes`, en MiB. */
  readonly rowsWeightMb: number;
  /** El tope de esas filas (`--cola`), o `null` si solo están las del peor caso. */
  readonly queueMb: number | null;
  /** Los bytes de las filas del peor caso en JSON, en MiB. */
  readonly jsonMb: number;
  /** Lo más que reservó el montón del proceso (sin los hilos), en MiB. */
  readonly heapMb: number;
  /** Lo más que tuvo el proceso fuera del montón (búferes, el clon que viaja), en MiB. */
  readonly outsideMb: number;
  /** Lo que el montón del hilo tenía reservado al terminar, en MiB (el mayor de los hilos). */
  readonly threadHeapMb: number;
  /**
   * Lo que ocupa la tabla que le llega a cada hilo, en MiB: está fuera de su montón (un `ArrayBuffer`
   * transferido) y el tope del hilo no la cuenta. 0 con `--viaje=filas`: su clon está en el montón.
   */
  readonly tableMb: number;
  /** Lo que tardó el motor en el hilo, en ms (el mayor de los hilos). */
  readonly motorMs: number;
}

const MIB = 1024 * 1024;

/**
 * Otras filas que esperan, hasta que con `weight` (las del peor caso) pesan `QUEUE_MB`: tandas de mil
 * filas de la misma tabla, cada una con sus propios textos (con `textos-distintos`, también distintos
 * de los de las demás tandas). Devuelve las tandas (quedan en el
 * proceso hasta el final, como las de los pedidos que esperan) y lo que pesan todas.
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
    // Como en el grupo: un pedido que espera guarda su tabla, y pesa lo que dice `packedWeight`.
    const packed = travel !== "filas" ? packRows({ columns, rows, truncated: false }) : undefined;
    const more = packed === undefined ? rowsBytes : packedWeight(packed, rowsBytes);
    if (total + more > QUEUE_MB * MIB) break;
    waiting.push(packed ?? rows);
    count += rows.length;
    total += more;
    // Cada tanda cede el turno: el temporizador ya corre y mide lo que bloquea la app, no esto.
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { waiting, rows: count, weight: total };
}

/** Las filas del peor caso, leídas como en la app, y lo que dejaron en el montón al leerlas. */
function readWorst(packed: Buffer | undefined) {
  const startHeap = process.memoryUsage().heapUsed;
  const rows = packed === undefined ? buildRows() : rowsOfFile(packed);
  const heapMb = (process.memoryUsage().heapUsed - startHeap) / MIB;
  return { rows, heapMb, jsonMb: jsonMbOf(rows) };
}

/**
 * La tabla del peor caso como llegaría si las filas se leyeran directo a columnas
 * (`--viaje=directo`): se arma de las filas leídas, que después se sueltan, y con ella van lo que
 * pesaban sus filas y sus MiB de JSON.
 */
function arrivedTable(packed: Buffer | undefined) {
  const rows = packed === undefined ? buildRows() : rowsOfFile(packed);
  const input = { columns, rows, truncated: false };
  return { table: packRows(input), rowsBytes: resultMemoryBytes(input), jsonMb: jsonMbOf(rows) };
}

/**
 * Lo que hace el proceso con las filas del peor caso antes de mandarlas, como `ShapeRunner.run`: las
 * pesa y arma la tabla por tandas que ceden el turno (`packRowsInTurns`), mientras el temporizador ya
 * mide. Devuelve su peso, lo que tardó cada parte y lo que viaja (la tabla, o las filas con
 * `--viaje=filas`). Las filas no salen de aquí cuando viaja la tabla: el proceso las suelta.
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
 * El peor caso en un hilo aparte (o en varios a la vez), con el tope de memoria de la talla,
 * mientras un temporizador de 10 ms mide cuánto espera el hilo del proceso (ADR 0175).
 * Cada hilo devuelve su resultado al proceso, como en la app. Sale con error si un hilo falla, si el
 * temporizador espera más de `TIMER_LATE_MAX_MS` o si el proceso pasa `RSS_BUDGET_MB`.
 */
async function inThreadWorst(): Promise<void> {
  // El archivo de la caché ya está en el proceso antes de leerlo, como en la app.
  const packed = generator === "json" ? packedRows(ROWS, 0) : undefined;
  // Lo que quedó de armar el archivo no es de la app: se limpia antes de empezar a medir.
  // Con `--viaje=directo`, la tabla llega armada: se arma aquí, con las filas que se sueltan antes de
  // empezar a medir.
  const arrived = travel === "directo" ? arrivedTable(packed) : undefined;
  // Lo que ocupa la tabla que llegó: ya está en la memoria de antes de medir, y se suma a mano.
  const arrivedMb = arrived === undefined ? 0 : arrived.table.buffer.byteLength / MIB;
  if (packed !== undefined || arrived !== undefined) collector()();
  const startRss = process.memoryUsage.rss();
  const read = arrived === undefined ? readWorst(packed) : { rows: [], heapMb: 0, ...arrived };
  const { heapMb, jsonMb } = read;
  // Desde aquí mide el temporizador: lo que bloquea al proceso pesar las filas y armar su tabla
  // también cuenta. Leer las filas (el `JSON.parse` de la caché) no es de las formas.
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
  // Lo que ocupa la tabla que viaja: después de soltarla, su búfer queda vacío.
  const tableMb = table === undefined ? 0 : table.buffer.byteLength / MIB;
  // Las filas, si viaja la tabla, ya no las guarda nadie (como en `ShapeRunner.run`).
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
  // En la etapa `hilo` el hilo recibe algo vacío. La tabla viaja como en el grupo: una copia
  // transferida por hilo, que el hilo suelta al terminar.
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
  // Las respuestas se quedan en el proceso hasta el final, como las tiene la app al responder.
  const done = await Promise.all(outcomes);
  const total = performance.now() - started;
  // Las filas que esperan siguen en el proceso hasta acá.
  const waitingRows = queue.waiting.length === 0 ? 0 : queue.rows;
  clearInterval(timer);
  await Promise.all(workers.map((worker) => worker.terminate()));
  // La tabla del proceso vive hasta que el pedido termina, como la del grupo (`release`).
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
  // `maxRSS` es lo más que llegó a tener el proceso entero, con sus hilos, en KiB.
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
 * Una corrida `--hilo` en un proceso aparte, con las mismas banderas que esta más `extra`: la memoria
 * residente máxima es de toda la vida del proceso, así que cada etapa necesita el suyo.
 */
function runApart(extra: readonly string[]): ThreadSummary {
  const passed = process.argv.slice(2).filter((arg) => arg !== STAGES_FLAG);
  const run = spawnSync(
    process.execPath,
    [...process.execArgv, fileURLToPath(import.meta.url), ...passed, THREAD_FLAG, ...extra],
    // Lo corta su propio tope: el peor caso entero tarda unos 3 s.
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
 * El recolector de basura, para medir lo que queda vivo. Una corrida medida solo lo llama antes de
 * empezar a medir, para limpiar lo que dejó armar el archivo de la caché.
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
 * Cuánto pesa cada etapa: una corrida aparte por etapa, cada una con la anterior, y la
 * diferencia es lo que suma esa etapa. Después, en este mismo proceso y con el recolector a mano, lo
 * que explica cada una: lo que ocupan vivas las filas, su copia y la salida, y los bytes del clon
 * que viaja. Por último, las variantes del peor caso hasta `motor` y el tope de hilo más chico con
 * el que el peor caso todavía cabe.
 */
async function stagesApart(): Promise<void> {
  /** Corridas por etapa: la memoria cambia de una a otra según cuándo limpia V8. */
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
    // Lo que viajaba antes: el clon estructurado de las filas, y su copia en el hilo.
    const message = serialize(input);
    const copy: unknown = deserialize(message);
    withCopy = live();
    travels = `el clon que viaja ${(message.byteLength / MIB).toFixed(1)} MiB; su copia en el montón ${(withCopy - withRows).toFixed(1)} MiB`;
    output = shapeResult(input, request, context).rows;
    if (copy === null) write("la copia salió vacía");
  } else {
    // Lo que viaja ahora: la tabla (fuera del montón) y, en cada tramo, su copia transferida.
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

  // El tope más chico del hilo con el que el peor caso cabe, de 8 en 8 MiB: lo que el hilo necesita
  // vivo, con las filas copiadas, lo que arma el motor y la salida.
  let fits = THREAD_MEMORY_MB;
  let fails = 8;
  while (fits - fails > 8) {
    const middle = Math.round((fits + fails) / 16) * 8;
    const summary = runApart([`${UNTIL_FLAG}salida`, `${MEMORY_FLAG}${middle}`]);
    if (summary.outOfMemory > 0) fails = middle;
    else fits = middle;
  }
  write(`tope de hilo más chico con el que cabe el peor caso: ${fits} MiB (con ${fails}, no cabe)`);
  // Lo que cuesta un tope justo: el motor limpia más seguido.
  const tight = runApart([`${UNTIL_FLAG}salida`, `${MEMORY_FLAG}${fits + 64}`]);
  write(
    `con tope ${fits + 64} MiB: el proceso suma ${tight.rssMb} MiB (${(tight.rssMb / jsonMb).toFixed(1)} por byte); motor ${tight.motorMs} ms${tight.outOfMemory > 0 ? " (no cupo)" : ""}`,
  );
}

/** Lo que el proceso le dice a cada hilo al arrancarlo. */
interface WorkerSetup {
  readonly timezone: string;
  readonly stage: Stage;
  readonly variant: Variant;
}

/** Lo que el hilo devuelve: las filas de salida, salvo antes de la etapa `salida`. */
interface WorkerReply {
  readonly ms: number;
  /**
   * Lo que el montón del hilo tenía reservado al terminar, en MiB. En la etapa `copia`, solo lo que
   * creció desde que el hilo cargó su código.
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
  // Cargar el código deja el montón en 33 o en 52 MiB: V8 dobla de un salto su parte joven, y un poco
  // más de código basta para que salte. Eso no es la copia.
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
