/**
 * Las filas de un resultado como una tabla por columnas en un solo `ArrayBuffer` (ADR
 * 0189, segunda ronda). Es como viajan al hilo de formas: el proceso arma la tabla una vez y suelta
 * las filas, y a cada tramo le manda al hilo una copia del búfer que se transfiere sin pasar por el
 * clon estructurado (`copyForTurn`). El hilo la lee celda por celda (`packedCells`) y la desprende al
 * terminar su tramo (`releasePacked`): su memoria se libera en el acto, sin esperar al recolector.
 *
 * Cada columna guarda, por fila, una marca de qué valor tiene (nulo, falso, verdadero, número,
 * texto u otro), el número si lo hay (`Float64Array`: conserva `-0` y `NaN`) y el código del texto o
 * del otro valor. Cada texto distinto de una columna se guarda una vez (un diccionario): en latin1 si
 * todas sus letras caben en un byte, y si no, en UTF-16 tal cual, con sus sustitutos sueltos. Así
 * leer la tabla da exactamente las mismas celdas que las filas. Lo que no es texto, número, booleano
 * ni nulo (un objeto o una lista de una columna `json`) va aparte, en `others`, y viaja con el clon
 * estructurado como antes. Una columna con textos casi todos distintos no usa diccionario y guarda
 * cada texto en el orden de las filas (`DICTIONARY_SHARE`). Una celda que falta (una fila más
 * corta) o que es `undefined` se lee como nulo, igual que la lee el motor (`row[index] ?? null`);
 * lo que sobra de una fila más larga no se guarda, porque el motor nunca lo lee.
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

/** Dónde está cada parte de una columna en el búfer, en bytes; -1 si la columna no la necesita. */
export interface PackedColumn {
  readonly tags: number;
  readonly numbers: number;
  readonly codes: number;
  /** El comienzo de cada texto del diccionario en `data`, y uno más al final. */
  readonly starts: number;
  /** 1 si el texto va en UTF-16, 0 si en latin1. */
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

/** Una letra que no cabe en un byte: cualquier unidad UTF-16 desde 0x100, sustitutos incluidos. */
const NOT_LATIN1 = /[Ā-￿]/;
const align = (bytes: number): number => Math.ceil(bytes / 8) * 8;
/** Lo que ocupa un texto en la tabla: un byte por letra en latin1, dos en UTF-16. */
const textBytes = (text: string): number => (NOT_LATIN1.test(text) ? 2 * text.length : text.length);

/**
 * Una columna guarda un diccionario (cada texto distinto una vez) mientras sus textos distintos son
 * a lo más una cuarta parte de las filas (y no menos de `DICTIONARY_FLOOR`). Si pasan de ahí, la
 * columna deja el diccionario y guarda cada texto en el orden de las filas: con textos casi todos
 * distintos (un instante, un código) el diccionario no ahorra nada y su `Map` pesaría tanto como los
 * textos. Las celdas que se leen son las mismas de las dos maneras.
 */
const DICTIONARY_SHARE = 4;
const DICTIONARY_FLOOR = 256;
/** Cuántas filas arma una tanda antes de mirar el reloj (`packRowsInTurns`). */
const BLOCK_ROWS = 512;
/** Lo más que corre una tanda de `packRowsInTurns` antes de ceder el turno, en ms. */
export const PACK_SLICE_MS = 8;

interface Plan {
  numbers: boolean;
  codes: boolean;
  /** Los textos distintos y su código; `undefined` si la columna dejó el diccionario. */
  dictionary: Map<string, number> | undefined;
  /** Los bytes de cada texto del diccionario, por código. */
  sizes: number[];
  /** Los textos que guarda: los distintos con diccionario, todos sin él. */
  entries: number;
  /** Sus bytes, con diccionario y sin él (el segundo cuenta cada celda de texto). */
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
 * Arma la tabla en pasos: cada `yield` deja hechas `BLOCK_ROWS` filas (primero el plan de todas, después
 * el llenado). Las filas no cambian mientras tanto (las de un resultado no se tocan después de
 * leerlas); si cambiaran, el llenado lo nota y lanza en vez de escribir fuera de su lugar.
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
    // Lo escrito tiene que ser lo planeado: si no, las filas cambiaron mientras se armaba.
    if (starts[place.entries] !== expected) throw changedRows();
  });
  return { columns: input.columns, truncated: input.truncated, count, buffer, layout, others };
}

const changedRows = (): Error => new Error("The rows changed while they were being packed");

/** Lo que escribe una celda de una columna en su lugar del búfer. */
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
  // El próximo texto que se guarda y dónde: con diccionario, los textos aparecen por primera vez en
  // el mismo orden que en el plan, así que su código es el próximo.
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

/** Arma la tabla de una vez, sin ceder el turno. Para lo chico (y las pruebas). */
export function packRows(input: Pick<QueryResult, "columns" | "rows" | "truncated">): PackedRows {
  const steps = packing(input);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

export interface PackTurns {
  /** Quien ya no espera: entre tanda y tanda se mira, y la promesa falla con lo que la cortó. */
  readonly signal?: AbortSignal | undefined;
  /** Lo más que corre una tanda, en ms (`PACK_SLICE_MS`). */
  readonly sliceMs?: number | undefined;
  /** El reloj, en ms. Las pruebas lo cambian para no depender del de la máquina. */
  readonly now?: (() => number) | undefined;
  /** Cómo se cede el turno: el que comparten todos los armados del proceso (`SharedTurns`). */
  readonly yieldTurn?: (() => Promise<void>) | undefined;
}

/**
 * El turno que comparten todos los armados del proceso: en cada vuelta del bucle de eventos corre
 * la tanda de uno solo, el primero de la fila, y el que termina su tanda vuelve al final. Si cada
 * armado cediera con su propio `setImmediate`, Node correría en una misma vuelta las tandas de todos
 * los que esperan, y veinte armados a la vez dejarían al proceso unos 150 ms sin atender un
 * temporizador (medido en el ADR 0189).
 *
 * La fila tiene a lo más un armado por pedido de formas abierto, y el grupo de hilos acota cuántos
 * hay (`SHAPE_QUEUE_MAX` más los que corren): no necesita un tope propio.
 */
export class SharedTurns {
  readonly #waiting: (() => void)[] = [];
  #scheduled = false;
  readonly #defer: (run: () => void) => void;

  /**
   * `defer` deja algo para la próxima vuelta del bucle (`setImmediate`: lo que se pide mientras
   * corre una vuelta queda para la siguiente, así entre dos tandas pasan los temporizadores). Las
   * pruebas lo cambian para correr las vueltas a mano.
   */
  constructor(defer: (run: () => void) => void = (run) => setImmediate(run)) {
    this.#defer = defer;
  }

  /** Espera el turno: se cumple en una vuelta en que no corre ningún otro armado. */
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
 * Arma la tabla por tandas: ninguna corre más de `sliceMs` (más lo que tarda un bloque de
 * `BLOCK_ROWS` filas) sin ceder el turno, así el proceso sigue atendiendo mientras tanto. Antes de la
 * primera también cede: quien la llama acaba de pesar las filas, y eso ya tomó su tiempo. Si la
 * señal se corta, falla con su razón y lo armado queda para el recolector. Cuando termina no guarda
 * nada de las filas.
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

/** Lo que ocupa la tabla fuera de `others`, en bytes. */
export const packedBytes = (packed: PackedRows): number => packed.buffer.byteLength;

/**
 * Lo que pesa un pedido de formas mientras está en curso, en bytes: lo más entre lo que pesaban sus
 * filas (`resultMemoryBytes`, la cuenta de siempre) y lo que guarda el pedido después de armar su
 * tabla, la tabla y lo que va fuera de ella (`others`). Así un pedido nunca cuenta menos que antes,
 * y los topes de la talla (`shapeRowsMb`) siguen valiendo.
 *
 * Lo que dura solo un rato no se cuenta aquí, como no se contaba el clon de las filas en cada tramo
 * antes del ADR 0189: mientras se arma la tabla conviven las filas y la tabla, y mientras corre un
 * tramo, la tabla y su copia en el hilo. Cada una de esas es a lo más lo que el pedido ya reserva,
 * así que todo lo de los pedidos en curso es a lo más el doble de lo reservado; la medida con la
 * cola llena (`shape-measure.ts --cola`) comprueba que eso cabe en la talla.
 */
export function packedWeight(packed: PackedRows, rowsBytes: number): number {
  const others = packed.others.length === 0 ? 0 : resultMemoryBytes({ rows: [packed.others] });
  return Math.max(rowsBytes, packedBytes(packed) + others);
}

/**
 * Lo que se le manda al hilo en un tramo: la misma tabla con una copia de su búfer, para pasarla en
 * la lista de transferencia. La tabla del proceso no cambia: sirve para el tramo siguiente y para un
 * hilo nuevo si este cae.
 */
export function copyForTurn(packed: PackedRows): {
  readonly packed: PackedRows;
  readonly transfer: ArrayBuffer;
} {
  const buffer = packed.buffer.slice(0);
  return { packed: { ...packed, buffer }, transfer: buffer };
}

/** Suelta la memoria de la tabla en el acto. Leerla después es un error. */
export function releasePacked(packed: PackedRows): void {
  if (!packed.buffer.detached) packed.buffer.transfer(0);
}

/** Una celda por fila y columna, como `row[index] ?? null`. */
export interface PackedCells {
  readonly count: number;
  cell(at: number, index: number): CommonValue;
}

/** La lectura de la tabla. Cada texto distinto se decodifica una sola vez, la primera que se lee. */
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
 * Las filas de una tabla, para lo que necesita recorrerlas enteras (la comparación de período en el
 * hilo de formas, ADR 0264). Son las mismas celdas que lee `packedCells`.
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
