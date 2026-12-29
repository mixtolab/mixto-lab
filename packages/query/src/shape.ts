/**
 * El motor de forma (tarea 6 de F2, ADR 0160): toma un resultado que el motor de consultas ya
 * entregó y le aplica las operaciones que el documento de página puede nombrar (ADR 0151,
 * «Enlace de datos»). No lee nada: trabaja sobre las columnas y las filas que recibe, que ya
 * pasaron por la decisión de acceso de quien pide (ADR 0032). Tampoco las cambia.
 *
 * El orden es siempre este:
 *
 * 1. `filters`, sobre las filas del resultado;
 * 2. `groupBy` y `measures`; con `minimum`, los grupos y las cifras de muy pocas filas se sacan aquí;
 * 3. los calculados que no miran un acumulado (el total de `share` es de todas las filas que
 *    pasaron el filtro, antes del límite);
 * 4. `sort`; con `minimum` y sin `sort`, los grupos van por sus claves, de menor a mayor;
 * 5. `limit`, y con `rest`, la fila del resto, calculada desde las filas del resultado y no desde
 *    los grupos: un promedio, un conteo distinto o una razón no se suman;
 * 6. los acumulados y lo que sale de ellos, sobre las filas como quedaron;
 * 7. se entregan solo las columnas que el widget usa (`slots`, `compare.measure` y `keep`).
 *
 * Por dentro trabaja con una tabla por columnas (ADR 0189): una fila de trabajo por grupo
 * (o por fila que pasó el filtro), sin copiar las filas de origen. Una columna de agrupación o del
 * resultado se lee de su fila de origen; una medida o un calculado se guarda en su columna, con los
 * números en un `Float64Array`. Recién al final se arman las filas que viajan, con las columnas que
 * viajan. El orden en que se calcula cada valor es el de siempre (grupo por grupo, medida por
 * medida), así un resultado con un valor fuera de tipo falla con el mismo error.
 *
 * Es sincrónico y no espera a nadie. Su trabajo está acotado por las filas del resultado (que el
 * motor corta en sus límites) por las operaciones que el esquema de la página deja nombrar.
 *
 * Nada de lo que llega con un problema se ignora: un campo que no está, un tipo que no calza o un
 * valor fuera de tipo (puede venir de la dirección web) es un error con su razón.
 */
import {
  type CommonType,
  type CommonValue,
  isCommonValue,
  type Row,
  toCommonValue,
} from "@mixto/connectors";
import {
  AppError,
  isAppError,
  orderDependentFields,
  type PageFieldRole,
  type PageShape,
} from "@mixto/core";
import type { Magnitude } from "@mixto/core/format";
import { type FormulaSummaryReader, type FormulaValue, readValue } from "@mixto/core/formula";
import type { ResultColumn } from "./access";
import { calendarDayIn, isCalendarDate } from "./dates";
import type { QueryResult } from "./execute";
import { type PackedCells, type PackedRows, packedCells } from "./packed-rows";
import {
  cellOfFormula,
  type FormulaField,
  type FormulaFields,
  type FormulaTotals,
  type GivenFormulas,
  givenTotals,
  prepareFormulas,
  rowCalculation,
  type ShapeFormulaContext,
  type ShapeNotice,
  startField,
  totalsOf,
} from "./shape-formulas";
import {
  addExact,
  averageExact,
  badValue,
  clockOf,
  compareExact,
  type Exact,
  finite,
  floatOf,
  formatExact,
  integerValue,
  type Ordering,
  orderingOf,
  parseExact,
  quotientExact,
  type Sortable,
  valueKey,
} from "./shape-values";

type PageFilter = NonNullable<PageShape["filters"]>[number];
type PageMeasure = NonNullable<PageShape["measures"]>[number];
type PageCalculated = NonNullable<PageShape["calculated"]>[number];

/**
 * Lo más largo que puede ser la lista de `in` y `not_in` cuando llega de una variable. Una fija
 * del documento tiene hasta 100 (ADR 0151); una elegida puede ser más larga, no sin fin.
 */
export const SHAPE_LIST_MAX = 10_000;

/** Un campo de salida, o la variable de tipo `field` que dice cuál. */
export type ShapeFieldRef = string | { readonly kind: "variable"; readonly name: string };

/** Lo que se pide de un resultado: una forma de la página (la principal o una de `extra`). */
export interface ShapeRequest {
  readonly shape?: PageShape | undefined;
  /** Ranura → campos. Solo viajan los campos que alguna ranura, `compare` o `keep` nombran. */
  readonly slots: Readonly<Record<string, readonly ShapeFieldRef[]>>;
  /** De la comparación aquí solo importa la medida contra la que se compara, que tiene que viajar. */
  readonly compare?: { readonly against: { readonly kind: string; readonly field?: string } };
  /**
   * Otros campos que tienen que viajar: el punto elegido de una interacción o los que nombran las
   * opciones del widget (ADR 0157). Quien pide los saca de la página, nunca de la petición.
   */
  readonly keep?: readonly string[] | undefined;
  /**
   * Lo que ya calculó la fuente, cuando las filas que se entregan no son todas las del dataset
   * (ADR 0226). Lo arma `shapeInSource`; nunca sale de la página ni de la petición.
   */
  readonly given?: ShapeGiven | undefined;
  /**
   * Cuántas filas tiene que haber detrás de lo que se entrega (ADR 0271). Se aplica apenas están las
   * medidas, antes de ordenar y de cortar: así ni el orden ni el límite dicen nada de lo que falta.
   * La fila del resto tampoco lo junta: si falta un grupo no sale, y si falta una cifra de algún grupo,
   * la suya va en nulo. Sin `sort`, los grupos no salen como los entrega la consulta, sino por sus
   * claves: ese orden podría seguir un valor que no se entrega.
   */
  readonly minimum?: ShapeMinimum | undefined;
}

export interface ShapeMinimum {
  readonly rows: number;
  /** La medida de la forma que cuenta las filas del grupo. Con menos, el grupo no sale. */
  readonly groupRows: string;
  /** Medida → la que cuenta los valores de los que sale. Con menos, va en nulo. */
  readonly valueRows: Readonly<Record<string, string>>;
  /** Con una medida que no se puede dar, no sale el grupo entero. */
  readonly whole: boolean;
}

/**
 * El período con que se compara, para `COMPARED` y `CHANGE` de las fórmulas (ADR 0283). Lo arma
 * `comparePeriod`, que es quien sabe con qué fecha va cada fecha; nunca sale de la página ni de la petición.
 */
export interface ShapeComparedPeriod {
  /** Sus filas, ya solo las de la comparación. La forma les aplica sus mismos filtros. */
  readonly input: Pick<QueryResult, "columns" | "rows">;
  /**
   * La llave de un grupo por los valores de sus cortes `cuts` (posiciones de `groupBy`, en orden). Con
   * `pair`, la del grupo del otro período con que se compara un grupo de este; `null`: no tiene pareja.
   */
  readonly key: (
    values: readonly CommonValue[],
    cuts: readonly number[],
    pair: boolean,
  ) => string | null;
}

export interface ShapeGiven {
  /** El total de un campo sobre todas las filas, para `share`. */
  readonly totals?: Readonly<Record<string, CommonValue>> | undefined;
  /** Las medidas de la fila del resto, por nombre. Sin filas fuera del límite, no viene. */
  readonly rest?: Readonly<Record<string, CommonValue>> | undefined;
  /** Cuántas filas había antes de `limit`, si las entregadas son menos. */
  readonly rowsBeforeLimit?: number | undefined;
  /** Lo que la fuente dejó fuera por `minimum`: cuántos grupos, y qué medidas le faltan a alguno. */
  readonly withheld?: { readonly groups: number; readonly measures: readonly string[] } | undefined;
  /** Las filas son las primeras en el orden pedido: ordenarlas y cortarlas no engaña. */
  readonly prefix?: boolean | undefined;
  /** Los totales que piden las fórmulas de una forma que agrupa (ADR 0274). */
  readonly formulas?: GivenFormulas | undefined;
}

/** Una variable de tipo `field`: lo elegido y los candidatos que la página declara. */
export interface ShapeFieldChoice {
  readonly value: unknown;
  readonly choices: readonly string[];
}

export interface ShapeContext {
  /** La zona del espacio: de ella depende en qué día cae un instante. */
  readonly timezone: string;
  /** El idioma del espacio: de él depende el orden del texto. */
  readonly locale: string;
  /**
   * El valor, ya resuelto, de cada variable que un filtro nombra (un rango de fechas es el par
   * `[desde, hasta]`). Sin elegir (`null`, texto vacío o lista vacía), el filtro no se aplica.
   */
  readonly variables: Readonly<Record<string, unknown>>;
  /** Las variables de tipo `field` que nombran `slots` o `sort`. */
  readonly fields?: Readonly<Record<string, ShapeFieldChoice>> | undefined;
  /** Lo que piden las fórmulas. Obligatorio si la forma tiene alguna: sin él, es un error de quien llama. */
  readonly formulas?: ShapeFormulaContext | undefined;
}

export type { ShapeFormulaContext };

export interface ShapedColumn {
  readonly name: string;
  readonly type: CommonType;
  /** `null` para una columna del resultado cuando la forma no agrupa ni agrega. */
  readonly role: PageFieldRole | null;
  /** Llega vacía por la clase de la columna de la que sale (ADR 0032). */
  readonly masked?: true;
  /** La moneda o la unidad de una fórmula, si se sabe: sale de las columnas que usa. */
  readonly magnitude?: Magnitude;
}

export interface ShapedResult {
  readonly columns: readonly ShapedColumn[];
  readonly rows: readonly Row[];
  /** Ranura → los campos que la ocupan, con las variables de campo ya resueltas. */
  readonly slots: Readonly<Record<string, readonly string[]>>;
  /**
   * Qué fila es la del resto, o `null`. Sus columnas de agrupación van en `null`, que un grupo
   * real también puede tener: por eso se marca aquí, y su nombre lo pone la pantalla.
   */
  readonly restRow: number | null;
  /** Cuántas filas había antes de `limit`. */
  readonly rowsBeforeLimit: number;
  /** Solo con `minimum`: cuántos grupos no salen, y cuántas de estas cifras van en nulo por él. */
  readonly withheld?: { readonly groups: number; readonly values: number };
  /** El resultado del que sale venía cortado: estas filas no son todas. */
  readonly truncated: boolean;
  /** Lo que hay que decir de las fórmulas que viajan, sobre las filas entregadas. Si no hay nada, no viene. */
  readonly notices?: readonly ShapeNotice[];
}

export type ShapeProblem =
  /** El campo no está (o quien pide no lo ve: no se distinguen). */
  | "unknown_field"
  /** El resultado trae dos columnas con ese nombre: las filas van por posición. */
  | "ambiguous_field"
  /** La forma entregaría dos campos con el mismo nombre. */
  | "duplicate_field"
  /** El tipo de la columna no sirve para esa operación. */
  | "wrong_type"
  /** Un filtro sobre una columna que llega vacía: filtraría todo y daría un cero falso. */
  | "field_masked"
  | "unknown_variable"
  /** Un valor de filtro o de variable que no es del tipo de la columna o de la operación. */
  | "invalid_value"
  /** `rest` sin `groupBy` ni `measures`: no se sabe cómo juntar las columnas del resto. */
  | "rest_needs_measures"
  /** Ordenar por un acumulado, que depende del orden. */
  | "sort_by_cumulative"
  /** Una fórmula no calza con las columnas de verdad. `cause` y `path` dicen en qué y dónde. */
  | "invalid_formula"
  /**
   * El resultado venía cortado y la forma necesita todas las filas: un total, un orden o un
   * límite sobre una parte darían un número o una lista que parecen completos y no lo son.
   */
  | "truncated_input";

/**
 * Por qué un resultado cortado no se pudo calcular en la fuente (ADR 0226). Va en `details.cause`
 * junto a `truncated_input`.
 */
export type SourceShapeCause =
  /** La fuente no declara cómo agrupar (`dialect.grouping`). */
  | "source_cannot_group"
  /** El orden pedido es de texto: la fuente no ordena como el idioma del espacio. */
  | "order_not_in_source"
  /** La consulta pide un orden y la fuente no lo conserva al resumir (`losesQueryOrder`). */
  | "query_order_not_kept"
  /** El menor o el mayor de un texto, o contar o agrupar un valor JSON. */
  | "measure_not_in_source"
  /** Un filtro de texto por rango, o de una fecha y hora sin ningún valor con qué saber su clase. */
  | "filter_not_in_source"
  /** La fila del resto con demasiados grupos arriba, o agrupados por un número `float`. */
  | "rest_not_in_source"
  /** Más grupos que el tope de filas, y la forma no pide solo los primeros. */
  | "too_many_groups"
  /** Los primeros empatan en más filas que el tope. */
  | "too_many_ties"
  /** Una fórmula pide algo que la fuente no sabe hacer igual (`dialect.formulas`). */
  | "formula_not_in_source"
  /** Los datos cambiaron entre una consulta y la siguiente de la misma respuesta. */
  | "source_changed"
  /** Más `SELECT` uno dentro de otro que los que admite la fuente (`dialect.nestedSelects`). */
  | "too_nested";

export function shapeError(problem: ShapeProblem, details: Record<string, string> = {}): AppError {
  return new AppError("validation_failed", "The shape cannot be applied to this result", {
    details: { reason: "shape_not_applicable", problem, ...details },
  });
}

/** Un valor por cada fila del resultado de origen, o de una columna ya calculada. */
type Cell = CommonValue;

/** Las filas del resultado de origen que entran en una cuenta, por su índice. */
type RowSet = ArrayLike<number> & Iterable<number>;

/** Una columna de la tabla de trabajo: el valor de cada fila de trabajo. */
interface WorkColumn {
  get(row: number): Cell;
}

/**
 * Una columna de la tabla de trabajo que se lee de su fila de origen: la fila de trabajo `row` es la
 * fila `origin[row]` del resultado. Es una clase, con `get` en el prototipo, y no un objeto con su
 * propio cierre: el motor arma una por columna en cada llamada, y la revisión de una página lo llama
 * miles de veces sobre muchas columnas y casi sin filas (`page-review-pool.test.ts`, ADR 0189).
 */
class SourceColumn implements WorkColumn {
  readonly #source: Source;
  readonly #index: number;
  readonly #origin: ArrayLike<number>;
  readonly #count: number;
  constructor(source: Source, index: number, origin: ArrayLike<number>, count: number) {
    this.#source = source;
    this.#index = index;
    this.#origin = origin;
    this.#count = count;
  }
  get(row: number): Cell {
    const at = row < this.#count ? (this.#origin[row] ?? -1) : -1;
    return at < 0 ? null : this.#source.cell(at, this.#index);
  }
}

/** Filas por cada número de la marca de presentes: caben en un entero chico de V8 (Smi). */
const PRESENT_BITS = 30;

/** Un arreglo de `length` ceros, armado con `push`: V8 lo guarda como arreglo rápido, no como diccionario. */
function zeros(length: number): number[] {
  const out: number[] = [];
  for (let at = 0; at < length; at += 1) out.push(0);
  return out;
}

/**
 * Una columna que calcula el motor: una medida o un calculado. Guarda los números en un
 * arreglo solo de números, que V8 guarda sin una caja por valor, y una marca por fila (un bit) de si
 * la fila ya tiene número; sin marca, la fila es nula. Pasa a una lista de valores la primera vez
 * que recibe otra cosa (el texto de una suma exacta, el valor de un `min` de textos), o un nulo
 * donde ya había un número. Devuelve el mismo valor que recibió. Todo vive en el montón de V8, así
 * el tope de memoria del hilo la cuenta (un `Float64Array` quedaría fuera).
 *
 * Cuando nadie la va a leer más, se suelta (`drop`): leerla después es un error del motor, no un nulo.
 */
class StoredColumn implements WorkColumn {
  readonly #length: number;
  #numbers: number[] | undefined;
  #present: number[] | undefined;
  #cells: Cell[] | undefined;
  #dropped = false;

  constructor(length: number) {
    this.#length = length;
    this.#numbers = zeros(length);
    this.#present = zeros(Math.ceil(length / PRESENT_BITS));
  }

  get(row: number): Cell {
    if (this.#dropped) throw new Error("The shape engine read a column it had let go");
    if (this.#cells !== undefined) return this.#cells[row] ?? null;
    const word = this.#present?.[Math.floor(row / PRESENT_BITS)] ?? 0;
    return (word >> (row % PRESENT_BITS)) & 1 ? (this.#numbers?.[row] ?? null) : null;
  }

  set(row: number, value: Cell): void {
    if (this.#dropped) throw new Error("The shape engine wrote a column it had let go");
    const numbers = this.#numbers;
    const present = this.#present;
    if (this.#cells === undefined && numbers !== undefined && present !== undefined) {
      const word = Math.floor(row / PRESENT_BITS);
      const bit = 1 << (row % PRESENT_BITS);
      const had = ((present[word] ?? 0) & bit) !== 0;
      if (typeof value === "number") {
        numbers[row] = value;
        present[word] = (present[word] ?? 0) | bit;
        return;
      }
      if (value === null && !had) return;
    }
    if (this.#cells === undefined) {
      const cells: Cell[] = [];
      for (let at = 0; at < this.#length; at += 1) cells.push(this.get(at));
      this.#cells = cells;
      this.#numbers = undefined;
      this.#present = undefined;
    }
    this.#cells[row] = value;
  }

  drop(): void {
    this.#dropped = true;
    this.#numbers = undefined;
    this.#present = undefined;
    this.#cells = undefined;
  }
}

interface Column {
  readonly name: string;
  readonly type: CommonType;
  readonly role: PageFieldRole | null;
  readonly masked: boolean;
}

const isNumeric = (type: CommonType): boolean =>
  type === "integer" || type === "decimal" || type === "float";

const cellAt = (row: Row, index: number): Cell => row[index] ?? null;

// ── Las columnas del resultado ─────────────────────────────────────────────────────────

/** El índice de cada columna por su nombre exacto; `null` si el nombre se repite. */
function indexByName(columns: readonly ResultColumn[]): ReadonlyMap<string, number | null> {
  const out = new Map<string, number | null>();
  columns.forEach((column, index) => {
    out.set(column.name, out.has(column.name) ? null : index);
  });
  return out;
}

/**
 * Lo que el motor lee del resultado: cuántas filas tiene y cada celda, por fila y columna. Las
 * celdas salen de las filas (`rowCells`) o de la tabla por columnas con que viajan al hilo de formas
 * (`packedCells`, ADR 0189): las dos dan lo mismo que `row[index] ?? null`.
 */
interface Source {
  readonly columns: readonly ResultColumn[];
  readonly count: number;
  cell(at: number, index: number): Cell;
  column(name: string): { index: number; type: CommonType; masked: boolean };
}

const rowCells = (rows: readonly Row[]): PackedCells => ({
  count: rows.length,
  cell: (at, index) => cellAt(rows[at] ?? [], index),
});

function sourceOf(columns: readonly ResultColumn[], cells: PackedCells): Source {
  const names = indexByName(columns);
  return {
    columns,
    count: cells.count,
    cell: cells.cell,
    column(name) {
      const index = names.get(name);
      if (index === null) throw shapeError("ambiguous_field", { field: name });
      const column = index === undefined ? undefined : columns[index];
      if (index === undefined || column === undefined) {
        throw shapeError("unknown_field", { field: name });
      }
      return { index, type: column.type, masked: column.masked === true };
    },
  };
}

// ── 1. Filtros ─────────────────────────────────────────────────────────────────────────

type Test = (value: Cell) => boolean;

/** Nada elegido: lo mismo que `variable_empty` en la visibilidad (ADR 0151). */
const isEmptyChoice = (value: unknown): boolean =>
  value === null || value === "" || (Array.isArray(value) && value.length === 0);

/**
 * Compara el valor de una fila con un valor del filtro: devuelve cómo queda la fila respecto de
 * ese valor (menor, igual o mayor). `null` es un valor de filtro que no es de ese tipo.
 */
type Against = (cell: NonNullable<Cell>) => number;

function exactOperand(raw: unknown): Exact | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
  } else if (typeof raw !== "string" || !/^-?\d+(?:\.\d+)?$/.test(raw) || raw.length > 1002) {
    return null;
  }
  try {
    const text = toCommonValue("decimal", raw);
    return text === null ? null : parseExact("decimal", text);
  } catch (error) {
    if (isAppError(error)) return null;
    throw error;
  }
}

interface FilterTools {
  readonly collator: Intl.Collator;
  /** El día en que cae un instante, en la zona del espacio. Se arma solo si hace falta. */
  day(instant: string): string;
  /** Falla ya si la zona del espacio no existe: sin esto, solo fallaría al llegar a un instante cercano. */
  checkZone(): void;
  /** El instante, en milisegundos. La última fila leída se recuerda: varios filtros la miran. */
  epoch(instant: string): number;
}

const DAY_MS = 86_400_000;

/** Antes de toda fecha y después de toda fecha, como texto. */
const BEFORE_CALENDAR = "0000-00-00";
const AFTER_CALENDAR = "9999-99-99";

function filterTools(context: ShapeContext, collator: Intl.Collator): FilterTools {
  let calendar: ((instant: Date) => string) | undefined;
  const known = new Map<string, string>();
  let lastCell = "";
  let lastEpoch = 0;
  return {
    collator,
    checkZone() {
      calendar ??= calendarDayIn(context.timezone);
    },
    epoch(instant) {
      if (instant === lastCell) return lastEpoch;
      const moment = Date.parse(`${instant.slice(0, 19)}Z`);
      if (Number.isNaN(moment)) throw badValue("datetime");
      lastCell = instant;
      lastEpoch = moment;
      return moment;
    },
    day(instant) {
      // El día se pregunta una vez por segundo distinto: la fracción no lo cambia.
      const key = instant.slice(0, 19);
      let day = known.get(key);
      if (day === undefined) {
        calendar ??= calendarDayIn(context.timezone);
        const moment = new Date(`${key}Z`);
        if (Number.isNaN(moment.getTime())) throw badValue("datetime");
        try {
          day = calendar(moment);
        } catch (error) {
          if (!isAppError(error) || error.details.reason !== "date_out_of_range") throw error;
          // En la zona del espacio, el instante cae antes del año 1 o después del 9999.
          day = moment.getUTCFullYear() < 5000 ? BEFORE_CALENDAR : AFTER_CALENDAR;
        }
        known.set(key, day);
      }
      return day;
    },
  };
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function operandOf(type: CommonType, raw: unknown, tools: FilterTools): Against | null {
  switch (type) {
    case "integer":
    case "decimal": {
      const operand = exactOperand(raw);
      return operand === null ? null : (cell) => compareExact(parseExact(type, cell), operand);
    }
    case "float": {
      const number = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
      return typeof number === "number" && Number.isFinite(number)
        ? (cell) => floatOf(cell) - number
        : null;
    }
    case "boolean":
      return typeof raw === "boolean" ? (cell) => Number(cell) - Number(raw) : null;
    case "text":
      if (typeof raw !== "string") return null;
      return (cell) => {
        if (typeof cell !== "string") throw badValue(type);
        // Igual es igual letra por letra; el idioma solo dice cuál va antes.
        return cell === raw ? 0 : tools.collator.compare(cell, raw) || compareText(cell, raw);
      };
    case "date":
      if (!isCalendarDate(raw)) return null;
      return (cell) => {
        if (typeof cell !== "string") throw badValue(type);
        return compareText(cell, raw);
      };
    case "time":
      if (typeof raw !== "string" || !isCommonValue("time", raw)) return null;
      return (cell) => {
        if (typeof cell !== "string") throw badValue(type);
        return compareText(cell, raw);
      };
    case "datetime": {
      // Con una fecha sola se compara el día entero: «hasta el 31» incluye todo el 31. Un
      // instante cae en el día que sea en la zona del espacio; una hora de reloj, en el suyo.
      if (isCalendarDate(raw)) {
        // Ninguna zona se aparta más de un día del tiempo universal: un instante a más de un día
        // antes del comienzo de ese día en UTC cae en un día anterior, y a más de dos después, en
        // uno posterior. Solo los de en medio piden el día exacto en la zona (ADR 0175).
        const start = Date.parse(`${raw}T00:00:00Z`);
        tools.checkZone();
        return (cell) => {
          if (typeof cell !== "string") throw badValue(type);
          if (!cell.endsWith("Z")) return compareText(cell.slice(0, 10), raw);
          const moment = tools.epoch(cell);
          if (moment < start - DAY_MS) return -1;
          if (moment >= start + 2 * DAY_MS) return 1;
          return compareText(tools.day(cell), raw);
        };
      }
      if (typeof raw !== "string" || !isCommonValue("datetime", raw)) return null;
      const instant = raw.endsWith("Z");
      return (cell) => {
        if (typeof cell !== "string") throw badValue(type);
        // Un instante y una hora de reloj sin zona no se comparan.
        if (cell.endsWith("Z") !== instant) throw shapeError("invalid_value");
        return compareText(clockOf(cell), clockOf(raw));
      };
    }
    case "json":
    case "binary":
      return null;
  }
}

/**
 * Si el valor de una fila es igual a alguno de la lista, sin recorrerla en cada fila. Cada valor
 * se revisa igual que en `eq` (`operand`), y dos valores son iguales si su llave lo es
 * (`valueKey`). En un `datetime`, una fecha sola vale por su día entero.
 */
function membership(
  type: CommonType,
  values: readonly unknown[],
  operand: (value: unknown) => Against,
  tools: FilterTools,
): (cell: NonNullable<Cell>) => boolean {
  const exact = new Set<string | null>();
  const days = new Set<string>();
  let instant: boolean | undefined;
  for (const raw of values) {
    operand(raw);
    if (type === "datetime" && isCalendarDate(raw)) {
      days.add(raw);
    } else if (type === "integer" || type === "decimal") {
      exact.add(valueKey("decimal", toCommonValue("decimal", raw)));
    } else if (type === "float") {
      exact.add(valueKey(type, finite(Number(raw))));
    } else {
      if (type === "datetime") instant = String(raw).endsWith("Z");
      exact.add(String(raw));
    }
  }
  return (cell) => {
    if (type !== "datetime") return exact.has(valueKey(type, cell));
    if (typeof cell !== "string") throw badValue(type);
    if (instant !== undefined && cell.endsWith("Z") !== instant) {
      throw shapeError("invalid_value");
    }
    if (days.size > 0 && days.has(cell.endsWith("Z") ? tools.day(cell) : cell.slice(0, 10))) {
      return true;
    }
    return exact.has(cell);
  };
}

/** La prueba de un filtro sobre su columna, o `null` si no se aplica. */
function filterTest(
  filter: PageFilter,
  type: CommonType,
  context: ShapeContext,
  tools: FilterTools,
): Test | null {
  if (!("value" in filter)) {
    return filter.op === "is_null" ? (value) => value === null : (value) => value !== null;
  }
  const { field, op } = filter;
  let raw: unknown;
  if (filter.value.kind === "variable") {
    const { name } = filter.value;
    if (!Object.hasOwn(context.variables, name)) {
      throw shapeError("unknown_variable", { variable: name });
    }
    raw = context.variables[name];
    if (isEmptyChoice(raw)) return null;
  } else {
    raw = filter.value.value;
  }
  if (type === "json" || type === "binary") throw shapeError("wrong_type", { field });
  const operand = (value: unknown): Against => {
    const against = operandOf(type, value, tools);
    if (against === null) throw shapeError("invalid_value", { field });
    return against;
  };
  // Un nulo no cumple ninguna comparación, tampoco `ne` ni `not_in`: como en SQL.
  const present =
    (test: (value: NonNullable<Cell>) => boolean): Test =>
    (value) =>
      value !== null && test(value);
  switch (op) {
    case "eq":
    case "ne":
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const against = operand(raw);
      const keeps: Record<typeof op, (order: number) => boolean> = {
        eq: (order) => order === 0,
        ne: (order) => order !== 0,
        gt: (order) => order > 0,
        gte: (order) => order >= 0,
        lt: (order) => order < 0,
        lte: (order) => order <= 0,
      };
      return present((value) => keeps[op](against(value)));
    }
    case "in":
    case "not_in": {
      if (!Array.isArray(raw) || raw.length > SHAPE_LIST_MAX) {
        throw shapeError("invalid_value", { field });
      }
      const inside = membership(type, raw, operand, tools);
      return present(op === "in" ? inside : (value) => !inside(value));
    }
    case "between": {
      if (!Array.isArray(raw) || raw.length !== 2) throw shapeError("invalid_value", { field });
      const from = operand(raw[0]);
      const to = operand(raw[1]);
      return present((value) => from(value) >= 0 && to(value) <= 0);
    }
  }
}

/** Los índices de las filas que pasan todos los filtros, en el orden del resultado. */
function filterRows(
  source: Source,
  shape: PageShape | undefined,
  context: ShapeContext,
  collator: Intl.Collator,
): number[] {
  const tools = filterTools(context, collator);
  const tests: { index: number; passes: Test }[] = [];
  for (const filter of shape?.filters ?? []) {
    const column = source.column(filter.field);
    const passes = filterTest(filter, column.type, context, tools);
    if (passes === null) continue;
    if (column.masked) throw shapeError("field_masked", { field: filter.field });
    tests.push({ index: column.index, passes });
  }
  const kept: number[] = [];
  for (let at = 0; at < source.count; at += 1) {
    if (tests.every(({ index, passes }) => passes(source.cell(at, index)))) kept.push(at);
  }
  return kept;
}

// ── 2. Agrupar y agregar ───────────────────────────────────────────────────────────────

/** Una medida sobre un conjunto de filas del resultado. */
interface Aggregate {
  readonly column: Column;
  of(rows: RowSet): Cell;
}

/** La suma de `float` con compensación (Neumaier): no depende de sumas parciales grandes. */
function sumFloats(values: Iterable<number>): number {
  let sum = 0;
  let lost = 0;
  for (const value of values) {
    const next = sum + value;
    lost += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum;
    sum = next;
  }
  return Number.isFinite(sum) ? sum + lost : sum;
}

/** Lee los números de una columna una sola vez, para todas las medidas y grupos que la usen. */
function numberReader(source: Source) {
  const exact = new Map<number, (Exact | null | undefined)[]>();
  return (index: number, type: CommonType) => {
    let parsed = exact.get(index);
    if (parsed === undefined) {
      parsed = new Array<Exact | null | undefined>(source.count);
      exact.set(index, parsed);
    }
    const known = parsed;
    return (at: number): Exact | null => {
      let value = known[at];
      if (value === undefined) {
        const cell = source.cell(at, index);
        value = cell === null ? null : parseExact(type, cell);
        known[at] = value;
      }
      return value;
    };
  };
}

type NumberReader = ReturnType<typeof numberReader>;

/** Los valores no nulos de una columna en esas filas. */
function* present(source: Source, index: number, rows: RowSet) {
  for (const at of rows) {
    const value = source.cell(at, index);
    if (value !== null) yield value;
  }
}

/** La suma exacta de esas filas y cuántas traían valor. */
function exactSum(read: (at: number) => Exact | null, rows: RowSet) {
  let sum: Exact = { coefficient: 0n, scale: 0 };
  let count = 0;
  for (const at of rows) {
    const value = read(at);
    if (value === null) continue;
    sum = addExact(sum, value);
    count += 1;
  }
  return { sum, count };
}

/** Una suma exacta como viaja en el tipo de su columna. */
const exactCell = (type: CommonType, value: Exact): Cell =>
  type === "integer" ? integerValue(value.coefficient) : formatExact(value);

/** La suma de una columna numérica en esas filas; `null` si ninguna trae valor, como en SQL. */
function sumOf(
  source: Source,
  numbers: NumberReader,
  index: number,
  type: CommonType,
  rows: RowSet,
): Cell {
  if (type === "float") {
    const values = Array.from(present(source, index, rows), floatOf);
    return values.length === 0 ? null : finite(sumFloats(values));
  }
  const { sum, count } = exactSum(numbers(index, type), rows);
  return count === 0 ? null : exactCell(type, sum);
}

/** La suma de una columna ya calculada, con la misma cuenta que `sumOf`. */
function sumCells(type: CommonType, rows: readonly number[], cell: (row: number) => Cell): Cell {
  const values = rows.map(cell).filter((value) => value !== null);
  if (values.length === 0) return null;
  if (type === "float") return finite(sumFloats(values.map(floatOf)));
  const zero: Exact = { coefficient: 0n, scale: 0 };
  return exactCell(
    type,
    values.reduce((sum: Exact, value) => addExact(sum, parseExact(type, value)), zero),
  );
}

function aggregateOf(
  measure: PageMeasure,
  source: Source,
  numbers: NumberReader,
  collator: Intl.Collator,
): Aggregate {
  const column = (type: CommonType, masked = false): Column => ({
    name: measure.name,
    type,
    role: "measure",
    masked,
  });
  if (measure.agg === "count_rows") {
    return { column: column("integer"), of: (rows) => rows.length };
  }
  const { index, type, masked } = source.column(measure.field);
  const wrongType = () => shapeError("wrong_type", { field: measure.field });
  // Una columna que llega vacía por permisos no da un cero: no hay medida (ADR 0032).
  const result = (out: CommonType, of: Aggregate["of"]): Aggregate => ({
    column: column(out, masked),
    of: masked ? () => null : of,
  });
  switch (measure.agg) {
    case "count":
      return result("integer", (rows) => {
        let count = 0;
        for (const at of rows) if (source.cell(at, index) !== null) count += 1;
        return count;
      });
    case "count_distinct":
      return result("integer", (rows) => {
        const seen = new Set<string | null>();
        for (const value of present(source, index, rows)) seen.add(valueKey(type, value));
        return seen.size;
      });
    case "sum":
      if (!isNumeric(type)) throw wrongType();
      return result(type, (rows) => sumOf(source, numbers, index, type, rows));
    case "avg": {
      if (!isNumeric(type)) throw wrongType();
      if (type === "float") {
        return result("float", (rows) => {
          const values = Array.from(present(source, index, rows), floatOf);
          return values.length === 0 ? null : finite(sumFloats(values) / values.length);
        });
      }
      return result("decimal", (rows) => {
        const { sum, count } = exactSum(numbers(index, type), rows);
        return count === 0 ? null : formatExact(averageExact(sum, count));
      });
    }
    case "min":
    case "max": {
      const ordering = orderingOf(type, collator);
      if (ordering === null) throw wrongType();
      const wanted = measure.agg === "min" ? -1 : 1;
      return result(type, (rows) => {
        let best: Cell = null;
        let bestKey: Sortable | undefined;
        for (const value of present(source, index, rows)) {
          const key = ordering.prepare(value);
          if (bestKey === undefined || Math.sign(ordering.compare(key, bestKey)) === wanted) {
            best = value;
            bestKey = key;
          }
        }
        return best;
      });
    }
  }
}

/** Los grupos, en el orden en que aparece su primera fila. */
interface Groups {
  readonly count: number;
  /** La primera fila de origen de cada grupo. */
  readonly first: Int32Array;
  /** El grupo de cada fila que pasó el filtro, por su lugar entre ellas. */
  readonly groupOf: Int32Array;
  /** Las filas de origen de un grupo, en el orden del resultado. */
  of(group: number): RowSet;
}

/**
 * Dos filas van al mismo grupo si, y solo si, la llave (`valueKey`) de cada columna de agrupación es
 * la misma. Cada llave se cambia por su número dentro de su columna, y el grupo se busca por esos
 * números: no se guarda un texto por grupo que repita los valores de la fila. Las filas
 * de todos los grupos van en un solo `Int32Array`, cada grupo en su trozo.
 */
function groupRows(
  source: Source,
  keys: readonly { index: number; type: CommonType }[],
  rows: readonly number[],
): Groups {
  const ids = keys.map(() => new Map<string | null, number>());
  const byIds = new Map<string, number>();
  const groupOf = new Int32Array(rows.length);
  const first: number[] = [];
  rows.forEach((at, position) => {
    const numbers = keys.map((k, j) => {
      const key = valueKey(k.type, source.cell(at, k.index));
      const seen = ids[j];
      if (seen === undefined) return 0;
      let id = seen.get(key);
      if (id === undefined) {
        id = seen.size;
        seen.set(key, id);
      }
      return id;
    });
    // Con una sola columna, su número ya es el del grupo: los dos cuentan por orden de aparición.
    const composite = numbers.length === 1 ? undefined : numbers.join(",");
    let group = composite === undefined ? (numbers[0] ?? 0) : byIds.get(composite);
    if (group === undefined) {
      group = first.length;
      byIds.set(composite ?? "", group);
    }
    if (group === first.length) first.push(at);
    groupOf[position] = group;
  });
  const starts = new Int32Array(first.length + 1);
  for (const group of groupOf) starts[group + 1] = (starts[group + 1] ?? 0) + 1;
  for (let group = 0; group < first.length; group += 1) {
    starts[group + 1] = (starts[group + 1] ?? 0) + (starts[group] ?? 0);
  }
  const members = new Int32Array(rows.length);
  const next = starts.slice(0, first.length);
  groupOf.forEach((group, position) => {
    const at = next[group] ?? 0;
    members[at] = rows[position] ?? 0;
    next[group] = at + 1;
  });
  return {
    count: first.length,
    first: Int32Array.from(first),
    groupOf,
    of: (group) => members.subarray(starts[group] ?? 0, starts[group + 1] ?? 0),
  };
}

// ── 3 y 6. Calculados ──────────────────────────────────────────────────────────────────

/** El número de un valor ya calculado, para dividirlo. `null` si es nulo. */
function numberOf(type: CommonType, value: Cell): Exact | number | null {
  if (value === null) return null;
  return type === "float" ? floatOf(value) : parseExact(type, value);
}

const asNumber = (value: Exact | number): number =>
  typeof value === "number" ? value : Number(formatExact(value));

/** `a / b`. `null` si falta alguno o si `b` es cero. */
function divide(a: Exact | number | null, b: Exact | number | null): number | null {
  if (a === null || b === null) return null;
  if (typeof a !== "number" && typeof b !== "number") return quotientExact(a, b);
  return finite(asNumber(a) / asNumber(b));
}

/** El acumulado de una columna, fila por fila. Un nulo no suma, y antes del primer valor es nulo. */
function runningSum(type: CommonType, values: readonly Cell[]): Cell[] {
  if (type === "float") {
    let sum: number | null = null;
    let lost = 0;
    return values.map((cell) => {
      if (cell !== null) {
        const value = floatOf(cell);
        const before: number = sum ?? 0;
        const next: number = before + value;
        lost += Math.abs(before) >= Math.abs(value) ? before - next + value : value - next + before;
        sum = next;
      }
      return sum === null ? null : finite(sum + lost);
    });
  }
  let sum: Exact | null = null;
  return values.map((cell) => {
    if (cell !== null) {
      const value = parseExact(type, cell);
      sum = sum === null ? value : addExact(sum, value);
    }
    return sum === null ? null : exactCell(type, sum);
  });
}

// ── El motor ───────────────────────────────────────────────────────────────────────────

function collatorOf(locale: string): Intl.Collator {
  try {
    return new Intl.Collator(locale);
  } catch {
    throw new AppError("internal", "The workspace language is not a valid locale", {
      details: { reason: "invalid_locale" },
    });
  }
}

export function resolveField(ref: ShapeFieldRef, context: ShapeContext): string {
  if (typeof ref === "string") return ref;
  const choice =
    context.fields && Object.hasOwn(context.fields, ref.name)
      ? context.fields[ref.name]
      : undefined;
  if (choice === undefined) throw shapeError("unknown_variable", { variable: ref.name });
  // El valor puede venir de la dirección web: solo vale un candidato de la página.
  if (typeof choice.value !== "string" || !choice.choices.includes(choice.value)) {
    throw shapeError("invalid_value", { variable: ref.name });
  }
  return choice.value;
}

/** Todas las filas en un solo grupo, que está aunque no haya ninguna. */
const oneGroup = (rows: readonly number[]): Groups => ({
  count: 1,
  first: Int32Array.of(rows[0] ?? -1),
  groupOf: new Int32Array(rows.length),
  of: () => rows,
});

/** El problema de una fórmula, con el nombre del campo que la trae. */
const formulaFieldError: Parameters<typeof prepareFormulas>[0]["problem"] = (field, problem) => {
  switch (problem.kind) {
    case "unknown_field":
    case "wrong_type":
      return shapeError(problem.kind, { field: problem.name });
    case "unknown_variable":
    case "invalid_value":
      return shapeError(problem.kind, { field, variable: problem.name });
    case "formula":
      return shapeError("invalid_formula", { field, cause: problem.reason, path: problem.path });
  }
};

/**
 * Las fórmulas de una forma, revisadas contra las columnas del dataset. `measures` da el tipo con que sale
 * cada medida de la forma. `null` si no tiene ninguna.
 */
export function formulasOf(
  shape: PageShape | undefined,
  columns: readonly ResultColumn[],
  measures: ReadonlyMap<string, { readonly type: CommonType; readonly masked: boolean }>,
  context: ShapeContext,
  compared = false,
): FormulaFields | null {
  if (!shape?.calculated?.some((one) => one.op === "formula")) return null;
  const names = indexByName(columns);
  return prepareFormulas({
    calculated: shape.calculated,
    aggregated: shape.groupBy !== undefined || shape.measures !== undefined,
    groupBy: shape.groupBy ?? [],
    measures: shape.measures ?? [],
    column: (name) => {
      const index = names.get(name);
      if (index === null) throw shapeError("ambiguous_field", { field: name });
      const column = index === undefined ? undefined : columns[index];
      return column === undefined ? null : { type: column.type, masked: column.masked === true };
    },
    output: (name) => measures.get(name) ?? null,
    timezone: context.timezone,
    values: context.variables,
    context: context.formulas,
    problem: formulaFieldError,
    compared,
  });
}

/** Los totales de las fórmulas en el otro período, y con qué grupo de él va cada grupo de este. */
interface ComparedTotals {
  /** Los de la pareja de un grupo de este período, por los valores de sus cortes. */
  readonly group: (values: readonly CommonValue[]) => FormulaSummaryReader;
  /** Los de todas sus filas. */
  readonly all: FormulaSummaryReader;
  /** Los de las filas que no son de la pareja de ninguno de esos grupos: la fila del resto. */
  readonly rest: (kept: readonly (readonly CommonValue[])[]) => FormulaSummaryReader;
}

/**
 * Cuenta las agrupaciones de `COMPARED` y `CHANGE` sobre las filas del otro período, con los mismos
 * filtros, cortes y medidas de la forma (ADR 0283). Cada agrupación se busca por su llave: un `TOTAL`
 * que deja fuera un corte tiene su valor aunque el grupo entero no esté en el otro período.
 */
function comparedTotals(
  period: ShapeComparedPeriod,
  prepared: FormulaFields,
  shape: PageShape | undefined,
  context: ShapeContext,
  collator: Intl.Collator,
): ComparedTotals {
  const source = sourceOf(period.input.columns, rowCells(period.input.rows));
  const numbers = numberReader(source);
  const kept = filterRows(source, shape, context, collator);
  const keys = (shape?.groupBy ?? []).map((name) => ({ name, ...source.column(name) }));
  const aggregates = new Map(
    (shape?.measures ?? []).map((m) => [m.name, aggregateOf(m, source, numbers, collator)]),
  );
  const byCuts = new Map<string, Groups>();
  const groupsOf = (cuts: readonly number[]): Groups => {
    const id = cuts.join(",");
    let found = byCuts.get(id);
    if (found === undefined) {
      found =
        cuts.length === 0
          ? oneGroup(kept)
          : groupRows(
              source,
              cuts.flatMap((at) => keys[at] ?? []),
              kept,
            );
      byCuts.set(id, found);
    }
    return found;
  };
  const allCuts = keys.map((_, at) => at);
  const own = groupsOf(allCuts);
  let outside: readonly number[] = [];
  const measure = (name: string, rows: RowSet): FormulaValue => {
    const aggregate = aggregates.get(name);
    if (aggregate === undefined) throw new AppError("internal", "The measure is not in the shape");
    return readValue(aggregate.of(rows), aggregate.column.type);
  };
  const totals = totalsOf({
    prepared,
    rows: kept,
    own,
    groupBy: groupsOf,
    column: (name) => {
      const { index, type } = source.column(name);
      return (row) => readValue(source.cell(row, index), type);
    },
    measure,
    ownMeasure: (name, group) => measure(name, group === "rest" ? outside : own.of(group)),
    compared: true,
  });
  const valuesOf = (row: number, cuts: readonly number[]) =>
    cuts.map((at) => {
      const key = keys[at];
      return key === undefined || row < 0 ? null : source.cell(row, key.index);
    });
  /** Por cada agrupación del otro período, el grupo de cada llave. */
  const places = prepared.plan.groupings.map(({ compared, cuts }) => {
    if (!compared) return null;
    const groups = groupsOf(cuts);
    const byKey = new Map<string, number>();
    for (let group = 0; group < groups.count; group += 1) {
      const key = period.key(valuesOf(groups.first[group] ?? -1, cuts), cuts, false);
      if (key === null) continue;
      if (byKey.has(key)) throw new AppError("internal", "Two groups of the period share a key");
      byKey.set(key, group);
    }
    return { cuts, byKey };
  });
  const pick = (values: readonly CommonValue[], cuts: readonly number[]) =>
    cuts.map((at) => values[at] ?? null);
  return {
    all: totals.all,
    group: (values) => (at, summary) => {
      const place = places[at];
      if (place === null || place === undefined) {
        throw new AppError("internal", "That total is not of the compared period");
      }
      const key = period.key(pick(values, place.cuts), place.cuts, true);
      // Sin pareja (el 29 de febrero contra un año sin él) no hay con qué comparar: vacío.
      if (key === null) return null;
      const group = place.byKey.get(key);
      // Con pareja y sin filas, cada total es el de ninguna fila: contar da cero.
      return group === undefined
        ? totals.none(at, summary)
        : totals.inGrouping(at, group)(at, summary);
    },
    rest: (staying) => {
      const taken = new Set(staying.flatMap((values) => period.key(values, allCuts, true) ?? []));
      const excluded: number[] = [];
      const members: number[] = [];
      for (let group = 0; group < own.count; group += 1) {
        const key = period.key(valuesOf(own.first[group] ?? -1, allCuts), allCuts, false);
        if (key !== null && taken.has(key)) continue;
        excluded.push(group);
        for (const row of own.of(group)) members.push(row);
      }
      members.sort((a, b) => a - b);
      outside = members;
      totals.addRest(excluded);
      return totals.rest;
    },
  };
}

/**
 * Aplica una forma a un resultado. No lo cambia: lo que entrega es nuevo.
 */
export function shapeResult(
  input: Pick<QueryResult, "columns" | "rows" | "truncated">,
  request: ShapeRequest,
  context: ShapeContext,
  compared?: ShapeComparedPeriod,
): ShapedResult {
  return shapeOf(input, rowCells(input.rows), request, context, compared);
}

/**
 * Lo mismo que `shapeResult`, sobre la tabla por columnas con que las filas viajan al hilo de formas
 * (`packRows`, ADR 0189). Da exactamente lo mismo que sobre las filas de las que salió.
 */
export function shapePacked(
  packed: PackedRows,
  request: ShapeRequest,
  context: ShapeContext,
): ShapedResult {
  return shapeOf(packed, packedCells(packed), request, context);
}

function shapeOf(
  input: Pick<QueryResult, "columns" | "truncated">,
  read: PackedCells,
  request: ShapeRequest,
  context: ShapeContext,
  compared?: ShapeComparedPeriod,
): ShapedResult {
  const { shape } = request;
  const calculated = shape?.calculated ?? [];
  const groupBy = shape?.groupBy ?? [];
  const measures = shape?.measures ?? [];
  const aggregated = shape?.groupBy !== undefined || shape?.measures !== undefined;
  const sort = (shape?.sort ?? []).map((s) => ({
    field: resolveField(s.field, context),
    direction: s.direction,
  }));
  const slots: Record<string, string[]> = Object.fromEntries(
    Object.entries(request.slots).map(([slot, refs]) => [
      slot,
      refs.map((ref) => resolveField(ref, context)),
    ]),
  );
  if (shape?.limit?.rest === true && !aggregated) throw shapeError("rest_needs_measures");
  const { given } = request;
  if (
    input.truncated &&
    given?.prefix !== true &&
    (aggregated ||
      sort.length > 0 ||
      shape?.limit !== undefined ||
      calculated.some((c) => c.op === "share"))
  ) {
    throw shapeError("truncated_input");
  }

  const collator = collatorOf(context.locale);
  const source = sourceOf(input.columns, read);
  const numbers = numberReader(source);
  const kept = filterRows(source, shape, context, collator);

  // Las columnas de salida de antes de los calculados, y una fila por grupo o por fila.
  const keys = groupBy.map((name) => ({ name, ...source.column(name) }));
  const aggregates = measures.map((m) => aggregateOf(m, source, numbers, collator));
  const columns: Column[] = aggregated
    ? [
        ...keys.map(
          (k): Column => ({ name: k.name, type: k.type, role: "dimension", masked: k.masked }),
        ),
        ...aggregates.map((a) => a.column),
      ]
    : source.columns.map(
        (c): Column => ({ name: c.name, type: c.type, role: null, masked: c.masked === true }),
      );

  const position = new Map<string, number | null>();
  const declare = (name: string, at: number) => {
    position.set(name, position.has(name) ? null : at);
  };
  columns.forEach((c, at) => {
    declare(c.name, at);
  });
  if (aggregated) {
    for (const [name, at] of position) {
      if (at === null) throw shapeError("duplicate_field", { field: name });
    }
  }
  const find = (name: string): { at: number; column: Column } => {
    const at = position.get(name);
    if (at === null) throw shapeError("ambiguous_field", { field: name });
    const column = at === undefined ? undefined : columns[at];
    if (at === undefined || column === undefined) {
      throw shapeError("unknown_field", { field: name });
    }
    return { at, column };
  };

  // La tabla de trabajo: una fila por grupo, o por fila que pasó el filtro, y una más al final para
  // la del resto. Las columnas de agrupación y las del resultado se leen de su fila de origen; las
  // medidas y los calculados se guardan en su columna.
  const groups: Groups | null = !aggregated
    ? null
    : keys.length === 0
      ? oneGroup(kept)
      : groupRows(source, keys, kept);
  const count = groups === null ? kept.length : groups.count;
  // La fila del resto no está en las columnas: cada columna la tiene aparte, en `restCells`, así
  // una columna se puede soltar sin perder la celda que el resto todavía necesita.
  const restAt = count;
  const restCells: Cell[] = [];
  const fromSource = (index: number, origin: ArrayLike<number>): WorkColumn =>
    new SourceColumn(source, index, origin, count);
  const stored = aggregates.map(() => new StoredColumn(count));
  // Sin agrupar, las columnas de la tabla de trabajo empiezan por todas las de origen, cada una leída
  // de su fila (`kept`). No se arma una columna de trabajo por cada una: la revisión de una página
  // llama al motor miles de veces sobre muchas columnas y casi sin filas, y ese armado por llamada
  // la hacía más lenta que el motor de antes (`page-review-pool.test.ts`, ADR 0189). En `cells`
  // quedan las demás, desde la posición `fromRows`.
  const fromRows = groups === null ? source.columns.length : 0;
  const cells: WorkColumn[] =
    groups === null ? [] : [...keys.map((k) => fromSource(k.index, groups.first)), ...stored];
  const workColumn = (at: number): WorkColumn | undefined =>
    at < fromRows ? undefined : cells[at - fromRows];
  /** El valor de una celda de la tabla de trabajo; la fila `restAt` es la del resto. */
  const cellOf = (row: number, at: number): Cell => {
    if (row === restAt) return restCells[at] ?? null;
    if (at >= fromRows) return workColumn(at)?.get(row) ?? null;
    const origin = row < count ? (kept[row] ?? -1) : -1;
    return origin < 0 ? null : source.cell(origin, at);
  };
  const setCell = (row: number, at: number, column: StoredColumn | undefined, value: Cell) => {
    if (row === restAt) restCells[at] = value;
    else column?.set(row, value);
  };
  /** Las medidas de una fila de trabajo, a partir de sus filas del resultado de origen. */
  const measureInto = (row: number, members: RowSet) => {
    aggregates.forEach((a, j) => {
      setCell(row, keys.length + j, stored[j], a.of(members));
    });
  };
  if (groups !== null) {
    for (let group = 0; group < groups.count; group += 1) measureInto(group, groups.of(group));
  }

  // Con un mínimo: los grupos que no salen, y los que salen con alguna cifra en nulo.
  const { minimum } = request;
  if (minimum !== undefined && groups === null) {
    throw new AppError("internal", "A shape without groups has no minimum to apply");
  }
  const withheld = new Set<number>();
  /** Fila de trabajo → las posiciones de sus cifras en nulo. */
  const incomplete = new Map<number, readonly number[]>();
  if (minimum !== undefined) {
    /** Cero no esconde nada: no hay ningún valor detrás. */
    const tooFew = (group: number, name: string) => {
      const behind = Number(cellOf(group, find(name).at) ?? 0);
      return behind !== 0 && !(behind >= minimum.rows);
    };
    const counted = Object.entries(minimum.valueRows);
    for (let group = 0; group < count; group += 1) {
      const lone = counted.filter(([, name]) => tooFew(group, name));
      if (tooFew(group, minimum.groupRows) || (minimum.whole && lone.length > 0)) {
        withheld.add(group);
        continue;
      }
      if (lone.length === 0) continue;
      const places = lone.map(([measure]) => find(measure).at);
      for (const at of places) setCell(group, at, stored[at - keys.length], null);
      incomplete.set(group, places);
    }
  }
  const withheldGroups = withheld.size + (given?.withheld?.groups ?? 0);

  // Cada calculado: sus columnas de entrada, ya revisadas, en el orden en que se declaran.
  const late = orderDependentFields(shape);
  // Las fórmulas se revisan contra las columnas del dataset: las de estas filas, salvo que la fuente ya
  // haya resumido.
  const prepared = formulasOf(
    given?.formulas === undefined ? shape : { ...shape, measures: [...given.formulas.measures] },
    given?.formulas?.columns ?? source.columns,
    new Map(aggregates.map((a) => [a.column.name, a.column])),
    context,
    compared !== undefined,
  );
  // Lo del otro período se cuenta sobre sus filas, que solo llegan con todas las de este.
  const looksBack = prepared?.plan.groupings.some((one) => one.compared) === true;
  if (looksBack && (compared === undefined || given !== undefined || groups === null)) {
    throw new AppError("internal", "The shape compares a period that did not come");
  }
  // Una fórmula puede resumir un grupo elegido por una condición: ningún conteo dice de cuántas filas sale.
  if (minimum !== undefined && prepared !== null) {
    throw new AppError("internal", "A shape with formulas has no minimum to apply");
  }
  const formulaOf = (name: string): FormulaField | undefined => prepared?.fields.get(name);
  interface Calculation {
    readonly spec: PageCalculated;
    readonly at: number;
    readonly column: Column;
    readonly values: StoredColumn;
    readonly inputs: readonly { at: number; column: Column }[];
  }
  function declareCalculation(
    spec: PageCalculated,
    column: Column,
    inputs: Calculation["inputs"],
  ): Calculation {
    const at = columns.length;
    columns.push(column);
    const values = new StoredColumn(count);
    cells.push(values);
    declare(spec.name, at);
    return { spec, at, column, values, inputs };
  }
  const calculations: Calculation[] = calculated.map((spec) => {
    if (spec.op === "formula") {
      const formula = formulaOf(spec.name);
      if (position.has(spec.name)) throw shapeError("duplicate_field", { field: spec.name });
      if (formula === undefined) throw new Error("The shape engine lost a formula");
      const { name, type, masked } = formula;
      return declareCalculation(
        spec,
        { name, type, role: "measure", masked },
        [...new Set(formula.inputs)].map(find),
      );
    }
    const names = spec.op === "ratio" ? [spec.numerator, spec.denominator] : [spec.field];
    const inputs = names.map((name) => {
      const found = find(name);
      if (found.column.role === "dimension") throw shapeError("unknown_field", { field: name });
      if (!isNumeric(found.column.type)) throw shapeError("wrong_type", { field: name });
      return found;
    });
    if (position.has(spec.name)) throw shapeError("duplicate_field", { field: spec.name });
    const column: Column = {
      name: spec.name,
      type: spec.op === "cumulative" ? (inputs[0]?.column.type ?? "float") : "float",
      role: "measure",
      masked: inputs.some((i) => i.column.masked),
    };
    return declareCalculation(spec, column, inputs);
  });

  const all = Array.from({ length: count }, (_, row) => row);
  const rows = withheld.size === 0 ? all : all.filter((row) => !withheld.has(row));
  // Los totales que piden las fórmulas. Se cuentan recién aquí, y una sola vez.
  let leaves:
    | (FormulaTotals & {
        addRest?: (groups: readonly number[], staying: readonly number[]) => void;
      })
    | undefined;
  /** Los valores de los cortes de un grupo de la respuesta. */
  const cutsOf = (group: number): CommonValue[] =>
    keys.map((k) => source.cell(groups?.first[group] ?? -1, k.index));
  const formulaTotals = (fields: FormulaFields) => {
    if (leaves !== undefined) return leaves;
    leaves = ownTotals(fields);
    if (!looksBack || compared === undefined) return leaves;
    // `COMPARED` y `CHANGE` leen sus agrupaciones del otro período; las demás, de este.
    const here = leaves;
    const there = comparedTotals(compared, fields, shape, context, collator);
    const isThere = fields.plan.groupings.map((one) => one.compared);
    const both =
      (mine: FormulaSummaryReader, theirs: () => FormulaSummaryReader): FormulaSummaryReader =>
      (at, summary) =>
        isThere[at] === true ? theirs()(at, summary) : mine(at, summary);
    let rest: FormulaSummaryReader | null = null;
    leaves = {
      group: (group) => {
        let pair: FormulaSummaryReader | undefined;
        return both(here.group(group), () => {
          pair ??= there.group(cutsOf(group));
          return pair;
        });
      },
      all: both(here.all, () => there.all),
      rest: both(here.rest, () => {
        if (rest === null) throw new Error("The shape engine read the rest before making it");
        return rest;
      }),
      counted: here.counted,
      addRest: (excluded, staying) => {
        here.addRest?.(excluded, staying);
        rest = there.rest(staying.map(cutsOf));
      },
    };
    return leaves;
  };
  const ownTotals = (fields: FormulaFields): NonNullable<typeof leaves> => {
    const own = groups ?? oneGroup(kept);
    const typeOf = (name: string) => find(name).column.type;
    if (given?.formulas !== undefined) {
      return givenTotals(
        fields,
        given.formulas,
        (group, at) => source.cell(own.first[group] ?? -1, at),
        typeOf,
      );
    }
    const aggregate = (name: string) => aggregates[find(name).at - keys.length];
    return totalsOf({
      prepared: fields,
      rows: kept,
      own,
      groupBy: (cuts) =>
        cuts.length === 0
          ? oneGroup(kept)
          : groupRows(
              source,
              cuts.flatMap((at) => keys[at] ?? []),
              kept,
            ),
      column: (name) => {
        const { index, type } = source.column(name);
        return (row) => readValue(source.cell(row, index), type);
      },
      measure: (name, members) => readValue(aggregate(name)?.of(members) ?? null, typeOf(name)),
      ownMeasure: (name, group) =>
        readValue(cellOf(group === "rest" ? restAt : group, find(name).at), typeOf(name)),
    });
  };
  /** Las filas donde a una fórmula le faltó una parte. */
  const halfRead = new Map<string, Set<number>>();
  const fillFormula = (
    calculation: Calculation,
    field: FormulaField,
    target: readonly number[],
  ) => {
    if (prepared === null || field.masked || field.unavailable !== undefined) return;
    const { at, values, column } = calculation;
    const missing = halfRead.get(field.name) ?? new Set<number>();
    halfRead.set(field.name, missing);
    if (groups === null) {
      const read = (name: string) => {
        const { at: from, column: of } = find(name);
        return (row: number): FormulaValue => readValue(cellOf(row, from), of.type);
      };
      const value = rowCalculation(prepared, field.formula, read);
      const flag = field.flag === null ? null : rowCalculation(prepared, field.flag, read);
      for (const row of target) {
        setCell(row, at, values, cellOfFormula(value(row), column.type));
        if (flag?.(row) === true) missing.add(row);
      }
      return;
    }
    const totals = formulaTotals(prepared);
    const next = startField(prepared, field);
    for (const row of target) {
      const cell = next(row === restAt ? totals.rest : totals.group(row));
      setCell(row, at, values, cellOfFormula(cell.value, column.type));
      if (cell.missing) missing.add(row);
    }
  };

  /**
   * El total de un campo: lo que vale sobre todas las filas que pasaron el filtro. No es la suma
   * de las filas de la salida: el total de un promedio es el promedio de todo.
   */
  const totals = new Map<string, { type: CommonType; value: Cell }>();
  const totalOf = (name: string): { type: CommonType; value: Cell } => {
    let total = totals.get(name);
    if (total !== undefined) return total;
    const calculation = calculations.find((c) => c.spec.name === name);
    const formula = formulaOf(name);
    if (
      (calculation === undefined || (formula !== undefined && groups === null)) &&
      given?.totals &&
      Object.hasOwn(given.totals, name)
    ) {
      const { column } = find(name);
      total = { type: column.type, value: column.masked ? null : (given.totals[name] ?? null) };
    } else if (calculation === undefined) {
      const { at, column } = find(name);
      const aggregate = aggregates[at - keys.length];
      total = {
        type: column.type,
        value: column.masked
          ? null
          : aggregated
            ? (aggregate?.of(kept) ?? null)
            : sumOf(source, numbers, at, column.type, kept),
      };
    } else if (formula !== undefined && prepared !== null) {
      const { at, column } = calculation;
      total = {
        type: column.type,
        value:
          formula.masked || formula.unavailable !== undefined
            ? null
            : groups === null
              ? sumCells(column.type, rows, (row) => cellOf(row, at))
              : cellOfFormula(
                  startField(prepared, formula)(formulaTotals(prepared).all).value,
                  column.type,
                ),
      };
    } else {
      const { spec, column } = calculation;
      if (spec.op === "formula") throw new Error("The shape engine lost a formula");
      if (spec.op === "cumulative") {
        total = totalOf(spec.field);
      } else if (spec.op === "share") {
        const base = totalOf(spec.field);
        const number = numberOf(base.type, base.value);
        total = { type: column.type, value: divide(number, number) };
      } else {
        const a = totalOf(spec.numerator);
        const b = totalOf(spec.denominator);
        total = {
          type: column.type,
          value: divide(numberOf(a.type, a.value), numberOf(b.type, b.value)),
        };
      }
    }
    totals.set(name, total);
    return total;
  };

  /** Llena la columna de un calculado en esas filas de trabajo. */
  const fill = (calculation: Calculation, target: readonly number[]) => {
    const { spec, at, values, inputs } = calculation;
    const formula = formulaOf(spec.name);
    if (formula !== undefined) {
      fillFormula(calculation, formula, target);
      return;
    }
    const [first, second] = inputs;
    if (first === undefined) return;
    const read = (row: number, from: { at: number; column: Column }) =>
      numberOf(from.column.type, cellOf(row, from.at));
    if (spec.op === "cumulative") {
      const running = runningSum(
        first.column.type,
        target.map((row) => cellOf(row, first.at)),
      );
      target.forEach((row, i) => {
        setCell(row, at, values, running[i] ?? null);
      });
      return;
    }
    if (spec.op === "share") {
      const total = totalOf(spec.field);
      const whole = numberOf(total.type, total.value);
      for (const row of target) setCell(row, at, values, divide(read(row, first), whole));
      return;
    }
    if (second === undefined) return;
    for (const row of target) {
      setCell(row, at, values, divide(read(row, first), read(row, second)));
    }
  };
  // Las columnas que viajan (se revisan al final, en el paso 7).
  const against = request.compare?.against;
  const wanted = new Set<string>([
    ...Object.values(slots).flat(),
    ...(against?.kind === "measure" && against.field !== undefined ? [against.field] : []),
    ...(request.keep ?? []),
  ]);
  // Lo que se lee de una columna después de llenar los calculados de antes del orden: el orden, lo
  // que viaja y los acumulados. Se busca sin fallar: un nombre que no está falla después, en su
  // lugar de siempre.
  const atOf = (name: string): number | undefined => position.get(name) ?? undefined;
  const readLater = new Set<number | undefined>([
    ...sort.map(({ field }) => atOf(field)),
    ...[...wanted].map(atOf),
    ...calculations
      .filter((c) => late.has(c.spec.name))
      .flatMap((c) => [c.at, ...c.inputs.map((input) => input.at)]),
    // El aviso de una fórmula por fila dice qué columnas venían vacías.
    ...(groups === null ? [...(prepared?.fields.values() ?? [])] : []).flatMap((one) =>
      one.flag === null ? [] : one.inputs.map(atOf),
    ),
  ]);
  /** El último calculado de antes del orden que lee cada columna. */
  const lastReader = new Map<number, Calculation>();
  for (const c of calculations) {
    if (late.has(c.spec.name)) continue;
    for (const input of c.inputs) lastReader.set(input.at, c);
  }
  /** Suelta una columna guardada que nadie más va a leer. */
  const release = (at: number) => {
    const column = workColumn(at);
    if (column instanceof StoredColumn && !readLater.has(at)) column.drop();
  };
  // Las medidas que ningún calculado lee, apenas están todas; cada otra columna, después de su
  // último lector. Se calcula todo igual, en el mismo orden: solo se suelta lo que ya no se lee.
  stored.forEach((_, j) => {
    if (!lastReader.has(keys.length + j)) release(keys.length + j);
  });
  for (const c of calculations) {
    if (late.has(c.spec.name)) continue;
    fill(c, rows);
    for (const input of c.inputs) if (lastReader.get(input.at) === c) release(input.at);
    if (!lastReader.has(c.at)) release(c.at);
  }

  // ── 4. Orden ──
  const sorters = sort.map(({ field, direction }) => {
    if (late.has(field)) throw shapeError("sort_by_cumulative", { field });
    const { at, column } = find(field);
    const ordering = orderingOf(column.type, collator);
    if (ordering === null) throw shapeError("wrong_type", { field });
    return { at, ordering, sign: direction === "asc" ? 1 : -1 };
  });
  let order: number[] = [...rows];
  // Con un mínimo (ADR 0271), sin orden pedido los grupos van por sus claves, de menor a mayor. Como
  // venían, seguirían el orden de la consulta del dataset, y si esa consulta ordena por un valor,
  // dejarían ver dónde cae una cifra que no se entrega (ADR 0282).
  if (sorters.length > 0 || minimum !== undefined) {
    // Con grupos, un empate se desempata por las columnas de agrupación, de menor a mayor: así
    // los N primeros no dependen de en qué orden entregó las filas la fuente.
    if (aggregated) {
      keys.forEach((k, at) => {
        const ordering: Ordering = orderingOf(k.type, collator) ?? {
          prepare: (value) => valueKey(k.type, value) ?? "",
          compare: (a, b) => compareText(String(a), String(b)),
        };
        sorters.push({ at, ordering, sign: 1 });
      });
    }
    const prepared = sorters.map(({ at, ordering }) =>
      all.map((row) => {
        const value = cellOf(row, at);
        return value === null ? null : ordering.prepare(value);
      }),
    );
    // Lo que siga empatado queda como venía: `sort` es estable.
    order.sort((x, y) => {
      for (let i = 0; i < sorters.length; i += 1) {
        const sorter = sorters[i];
        const a = prepared[i]?.[x] ?? null;
        const b = prepared[i]?.[y] ?? null;
        if (sorter === undefined || (a === null && b === null)) continue;
        // El nulo va al final en los dos sentidos.
        if (a === null) return 1;
        if (b === null) return -1;
        const compared = sorter.ordering.compare(a, b);
        if (compared !== 0) return compared * sorter.sign;
      }
      return 0;
    });
  }

  // ── 5. Límite y resto ──
  const rowsBeforeLimit = given?.rowsBeforeLimit ?? order.length;
  const limit = shape?.limit;
  let excluded: number[] = [];
  if (limit !== undefined && order.length > limit.count) {
    excluded = order.slice(limit.count);
    order = order.slice(0, limit.count);
  }
  const output: number[] = order;
  let restRow: number | null = null;
  // Sin medidas ni fórmulas, una fila del resto no diría nada.
  const restGiven = given?.rest;
  if (
    limit?.rest === true &&
    withheldGroups === 0 &&
    (excluded.length > 0 || restGiven !== undefined) &&
    (aggregates.length > 0 || prepared !== null) &&
    groups !== null
  ) {
    // Sus columnas de agrupación van en nulo: la fila del resto no tiene fila de origen.
    if (restGiven === undefined) {
      const members: number[] = [];
      for (const i of excluded) for (const at of groups.of(i)) members.push(at);
      members.sort((a, b) => a - b);
      measureInto(restAt, members);
      if (prepared !== null) formulaTotals(prepared).addRest?.(excluded, output);
    } else {
      aggregates.forEach((a, j) => {
        restCells[keys.length + j] = a.column.masked ? null : (restGiven[a.column.name] ?? null);
      });
    }
    const missing = new Set([
      ...[...incomplete.values()].flat(),
      ...(given?.withheld?.measures ?? []).map((name) => find(name).at),
    ]);
    for (const at of missing) restCells[at] = null;
    if (missing.size > 0) incomplete.set(restAt, [...missing]);
    for (const c of calculations) if (!late.has(c.spec.name)) fill(c, [restAt]);
    restRow = output.length;
    output.push(restAt);
  }

  // ── 6. Acumulados ──
  for (const c of calculations) if (late.has(c.spec.name)) fill(c, output);

  // ── 7. Lo que viaja ──
  const chosen = [...wanted].map((name) => find(name)).sort((a, b) => a.at - b.at);
  const notices = chosen.flatMap(({ column }): ShapeNotice[] => {
    const formula = formulaOf(column.name);
    if (formula === undefined || prepared === null || formula.masked) return [];
    const { name: field, emptyVariables } = formula;
    if (formula.unavailable !== undefined) return [{ code: formula.unavailable, field }];
    const missing = output.filter((row) => halfRead.get(field)?.has(row));
    const found = emptyVariables.map(
      (variable): ShapeNotice => ({ code: "empty_variable", field, variable }),
    );
    if (missing.length === 0 && groups === null) return found;
    if (groups === null) {
      const empty = formula.inputs.filter((name) => {
        const { at } = find(name);
        return missing.some((row) => cellOf(row, at) === null);
      });
      const count = missing.length;
      return [...found, { code: "empty_operands", field, of: "rows", count, columns: empty }];
    }
    // Entre totales se cuentan los grupos; por fila, las filas de los grupos que se entregan.
    if (missing.length > 0) {
      found.push({ code: "empty_operands", field, of: "groups", count: missing.length });
    }
    let count = 0;
    const empty: string[] = [];
    prepared.counts.forEach((one, i) => {
      if (one.field !== field) return;
      const { counted } = formulaTotals(prepared);
      const sum = output.reduce((so, row) => so + counted(i, row === restAt ? "rest" : row), 0);
      if (one.column === null) count += sum;
      else if (sum > 0 && !empty.includes(one.column)) empty.push(one.column);
    });
    if (count > 0) found.push({ code: "empty_operands", field, of: "rows", count, columns: empty });
    return found;
  });
  return {
    columns: chosen.map(({ column }): ShapedColumn => {
      const magnitude = formulaOf(column.name)?.magnitude ?? null;
      return {
        name: column.name,
        type: column.type,
        role: column.role,
        ...(column.masked ? { masked: true as const } : {}),
        ...(magnitude === null ? {} : { magnitude }),
      };
    }),
    rows: output.map((row) => chosen.map(({ at }) => cellOf(row, at))),
    slots,
    restRow,
    rowsBeforeLimit,
    ...(minimum === undefined
      ? {}
      : {
          withheld: {
            groups: withheldGroups,
            values: output
              .flatMap((row) => incomplete.get(row) ?? [])
              .filter((at) => chosen.some((one) => one.at === at)).length,
          },
        }),
    truncated: input.truncated,
    ...(notices.length === 0 ? {} : { notices }),
  };
}
