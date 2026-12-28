/**
 * El alineado de una comparación (tarea 7 de F2, ADR 0162): toma el resultado actual y el del
 * período con que se compara, aplica a los dos la misma forma (ADR 0160) y empareja sus filas.
 *
 * Se empareja por llave, nunca por posición: las dimensiones son iguales y la fecha pasa por la
 * regla. Así un día sin datos en una de las series queda como hueco y no corre a los demás.
 *
 * No lee nada: los dos resultados llegan de quien llama, que los pidió con el acceso de la persona.
 */
import type { CommonValue, Row } from "@mixto/connectors";
import { calculatedInputs, type PageShape } from "@mixto/core";
import { FORMULA_FUNCTIONS, type FormulaNode } from "@mixto/core/formula";
import { CALENDAR_MAX_DAYS, type CalendarAlignment, shiftDate, shiftRange } from "./compare-dates";
import { comparisonProblem, type PeriodAlignment, shiftOf } from "./compare-rules";
import { type TimePoint, timeKey, timeReader } from "./compare-times";
import { type ComparedValue, compareValues, uncompared } from "./compare-variation";
import { addDays, type DateRange, rangeLength } from "./dates";
import type { QueryResult } from "./execute";
import {
  type ShapeContext,
  type ShapedColumn,
  type ShapedResult,
  type ShapeRequest,
  shapeResult,
} from "./shape";
import { badValue, valueKey } from "./shape-values";

type Raw = Pick<QueryResult, "columns" | "rows" | "truncated">;
type PageCalculated = NonNullable<PageShape["calculated"]>[number];

// ── El plan: qué se pide y con qué se empareja cada fecha ──────────────────────────────

export interface PeriodPlan {
  /** El rango actual, ya resuelto. */
  readonly current: DateRange;
  /** Lo que se le pide a la fuente. `null`: ninguna fecha tiene con qué compararse. */
  readonly fetch: DateRange | null;
  /** La fecha con la que se compara una fecha actual. */
  readonly pairOf: (date: string) => string | null;
  /**
   * Las únicas fechas de `fetch` que son la comparación, cuando no son todas (un calendario con
   * parejas salteadas). `null`: la comparación es `fetch` entero.
   */
  readonly only: ReadonlySet<string> | null;
}

export function planShift(
  alignment: Exclude<PeriodAlignment, { kind: "calendar" }>,
  current: DateRange,
): PeriodPlan {
  const rule = shiftOf(alignment, current);
  return {
    current,
    fetch: shiftRange(current, rule),
    pairOf: (date) => shiftDate(date, rule),
    only: null,
  };
}

export function planCalendar(alignment: CalendarAlignment, current: DateRange): PeriodPlan {
  return {
    current,
    fetch: alignment.range,
    pairOf: (date) => alignment.pairs.get(date) ?? null,
    only: alignment.contiguous ? null : new Set(alignment.pairs.values()),
  };
}

// ── Lo que sale ────────────────────────────────────────────────────────────────────────

export interface ComparedRow {
  /** La fecha con la que se compara la de esta fila. `null` sin fecha o sin pareja. */
  readonly comparedWith: string | null;
  /** Un valor por cada columna de `measures`, en su orden. */
  readonly values: readonly ComparedValue[];
}

/** Un punto que solo está en el período de comparación: el hueco está en la serie actual. */
export interface ComparisonOnlyRow {
  /** Los valores de las dimensiones, en el orden de `dimensions`, como vienen de la comparación. */
  readonly keys: readonly CommonValue[];
  /** La fecha actual que se compara con esta, o `null` si ninguna del rango. */
  readonly currentDate: string | null;
  readonly values: readonly ComparedValue[];
}

export interface ComparedResult {
  /** El resultado actual con su forma, igual que sin comparar. */
  readonly current: ShapedResult;
  /** Las columnas que se comparan. */
  readonly measures: readonly string[];
  /** Las columnas por las que se emparejan las filas. */
  readonly dimensions: readonly string[];
  /** La dimensión de fecha que pasa por la regla, o `null`. */
  readonly dateDimension: string | null;
  /** Una por cada fila de `current`, en su orden. */
  readonly rows: readonly ComparedRow[];
  /** Vacío si la forma cortó filas con `limit`: ahí no se sabe qué falta. */
  readonly comparisonOnly: readonly ComparisonOnlyRow[];
}

export interface CompareInput {
  readonly request: ShapeRequest;
  readonly context: ShapeContext;
  /** Las columnas del dataset que son medidas: lo usa una forma que no agrupa. */
  readonly datasetMeasures: ReadonlySet<string>;
  /** La ruta de `compare` en el documento, para los errores. */
  readonly path: string;
  /**
   * La columna del resultado que trae la fecha que filtra el rango que se desplaza: la `column`
   * de su parámetro en la definición (ADR 0176). `null`: el dataset no la dice, y una serie de
   * fechas no se compara. Solo la mira la comparación contra otro período.
   */
  readonly rangeColumn: string | null;
}

const isNumeric = (column: ShapedColumn): boolean =>
  column.type === "integer" || column.type === "decimal" || column.type === "float";

const isTime = (type: string): boolean => type === "date" || type === "datetime";

/** El resultado actual, con las columnas por las que se empareja aunque ninguna ranura las use. */
function shapeCurrent(input: CompareInput, current: Raw): ShapedResult {
  const keep = [...(input.request.keep ?? []), ...(input.request.shape?.groupBy ?? [])];
  return shapeResult(current, { ...input.request, keep }, input.context);
}

interface Layout {
  readonly measures: readonly { name: string; at: number; column: ShapedColumn }[];
  readonly dimensions: readonly { name: string; at: number; column: ShapedColumn }[];
}

function layoutOf(input: CompareInput, shaped: ShapedResult): Layout {
  const measures: Layout["measures"][number][] = [];
  const dimensions: Layout["dimensions"][number][] = [];
  shaped.columns.forEach((column, at) => {
    const entry = { name: column.name, at, column };
    const isMeasure =
      column.role === "measure" || (column.role === null && input.datasetMeasures.has(column.name));
    if (!isMeasure) dimensions.push(entry);
    else if (isNumeric(column)) measures.push(entry);
  });
  if (measures.length === 0) throw comparisonProblem(input.path, "nothing_to_compare");
  return { measures, dimensions };
}

const cell = (row: Row | undefined, at: number): CommonValue => row?.[at] ?? null;

// ── Otra medida del mismo resultado ────────────────────────────────────────────────────

/** Compara contra una columna que la consulta ya trae: no se desplaza ni se consulta nada. */
export function compareMeasure(input: CompareInput, current: Raw, field: string): ComparedResult {
  // La columna contra la que se compara viaja siempre, la nombre o no la forma que llega.
  const keep = [...(input.request.keep ?? []), field];
  const shaped = shapeCurrent({ ...input, request: { ...input.request, keep } }, current);
  const base = shaped.columns.findIndex((column) => column.name === field);
  const against = shaped.columns[base];
  if (against === undefined || !isNumeric(against)) {
    throw comparisonProblem(`${input.path}/against/field`, "against_not_numeric", { name: field });
  }
  const layout = layoutOf(
    { ...input, datasetMeasures: new Set([...input.datasetMeasures, field]) },
    shaped,
  );
  const measures = layout.measures.filter((measure) => measure.name !== field);
  if (measures.length === 0) throw comparisonProblem(input.path, "nothing_to_compare");
  return {
    current: shaped,
    measures: measures.map((m) => m.name),
    dimensions: layout.dimensions.map((d) => d.name),
    dateDimension: null,
    rows: shaped.rows.map((row) => ({
      comparedWith: null,
      values: measures.map((m) =>
        m.column.masked === true || against.masked === true
          ? uncompared(cell(row, m.at), "masked")
          : compareValues(
              { type: m.column.type, value: cell(row, m.at) },
              { type: against.type, value: cell(row, base) },
            ),
      ),
    })),
    comparisonOnly: [],
  };
}

// ── Contra otro período ────────────────────────────────────────────────────────────────

/**
 * Un filtro de la forma sobre una fecha dejaría fuera, en el otro período, justo lo que se quiere
 * traer: la comparación saldría vacía o recortada y parecería un dato.
 */
function assertNoDateFilter(input: CompareInput, current: Raw): void {
  for (const filter of input.request.shape?.filters ?? []) {
    if (!("value" in filter)) continue;
    if (filter.value.kind === "variable") {
      const chosen = input.context.variables[filter.value.name];
      if (chosen === null || chosen === "" || (Array.isArray(chosen) && chosen.length === 0)) {
        continue;
      }
    }
    const column = current.columns.find((c) => c.name === filter.field);
    if (column !== undefined && isTime(column.type)) {
      throw comparisonProblem(input.path, "date_filter_not_comparable", { field: filter.field });
    }
  }
}

/** Lee cada texto de fecha una sola vez: leer un instante en una zona es lo caro. */
function cachedReader(timezone: string): (value: CommonValue) => TimePoint | null {
  const read = timeReader(timezone);
  const known = new Map<string, TimePoint>();
  return (value) => {
    if (value === null) return null;
    if (typeof value !== "string") throw badValue("datetime");
    let point = known.get(value);
    if (point === undefined) {
      const found = read(value);
      if (found === null) throw badValue("datetime");
      known.set(value, found);
      point = found;
    }
    return point;
  };
}

/**
 * Las fechas de la serie tienen que caer en el rango que se pidió. Que la columna sea la del rango
 * ya lo probó `assertRangeColumn`; esto prueba que la consulta filtra de verdad por ella: ningún
 * punto cae después del final del rango, y antes del principio solo puede caer uno, el tramo
 * (semana o mes) ya empezado.
 *
 * Con instantes además importa en qué zona corta los días la fuente. Si no es la del espacio (la
 * sesión de la fuente en UTC, por ejemplo), entrega horas del día de al lado, y cuando la hora
 * cambia entre los dos períodos las ventanas dejan de calzar: saldría «sin dato» en una hora que la
 * fuente sí tiene. Por eso un instante antes del rango solo vale si es el principio de su día en la
 * zona del espacio, que es lo que da un tramo cortado en ella.
 */
function assertDatesOfRange(
  input: CompareInput,
  name: string,
  points: readonly { value: CommonValue; point: TimePoint | null }[],
  range: DateRange,
): void {
  const before = new Set<string>();
  const reject = (reason: "date_dimension_outside_range" | "date_dimension_other_zone") =>
    comparisonProblem(input.path, reason, { name, from: range.from, to: range.to });
  for (const { value, point } of points) {
    if (point === null) continue;
    const day = point.date;
    if (day >= range.from && day <= range.to) continue;
    const early = day < range.from;
    if (typeof value === "string" && value.endsWith("Z") && !(early && point.dayStart)) {
      const nextDoor = early ? addDays(day, 1) === range.from : addDays(range.to, 1) === day;
      throw reject(nextDoor ? "date_dimension_other_zone" : "date_dimension_outside_range");
    }
    if (early) before.add(day);
    if (!early || before.size > 1) throw reject("date_dimension_outside_range");
  }
}

/**
 * La dimensión de fecha es la que se desplaza: tiene que ser la fecha que el rango filtra, y eso
 * lo dice el dataset (ADR 0176). Sin dimensión de fecha (un total, o grupos sin fecha) no hay nada
 * que probar: la guarda de `range_param_not_applied` ya prueba que el rango llega a la fuente.
 *
 * Con la dimensión, el nombre tiene que ser el de la columna del rango. Sin columna dicha no se
 * puede probar, y se niega: otra fecha que cabe entera en el rango (el alta de quien compra, con
 * el rango sobre la compra) pasaría `assertDatesOfRange` y emparejaría filas que no corresponden.
 */
function assertRangeColumn(input: CompareInput, dateDimension: string | undefined): void {
  if (dateDimension === undefined) return;
  const { rangeColumn, path } = input;
  if (rangeColumn === null) {
    throw comparisonProblem(path, "date_dimension_unproven", { name: dateDimension });
  }
  if (dateDimension !== rangeColumn) {
    throw comparisonProblem(path, "date_dimension_not_range", {
      name: dateDimension,
      column: rangeColumn,
    });
  }
}

/** Si una fórmula mira otras filas de la respuesta: un `TOTAL` o un acumulado. */
const looksOutside = (node: FormulaNode): boolean =>
  node.kind === "call" &&
  (FORMULA_FUNCTIONS.get(node.fn)?.use === "context" || node.args.some(looksOutside));

/** Los calculados cuyo valor en la fila del resto no se puede sacar de las filas que quedaron fuera. */
function wholeResultCalculations(calculated: readonly PageCalculated[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const c of calculated) {
    const whole = c.op === "formula" ? looksOutside(c.formula) : c.op !== "ratio";
    if (whole || calculatedInputs(c).some((ref) => names.has(ref))) names.add(c.name);
  }
  return names;
}

/** De la fecha de comparación a la fecha actual. Se arma solo si hay puntos sueltos. */
function inverseOf(plan: PeriodPlan): (date: string) => string | null {
  let inverse: Map<string, string> | undefined;
  return (date) => {
    if (inverse === undefined) {
      inverse = new Map();
      // Más de cien años de días no se recorren: esos puntos quedan sin su fecha actual.
      const length = rangeLength(plan.current);
      if (length <= CALENDAR_MAX_DAYS) {
        for (let offset = 0; offset < length; offset += 1) {
          const day = addDays(plan.current.from, offset);
          const pair = plan.pairOf(day);
          if (pair !== null) inverse.set(pair, day);
        }
      }
    }
    return inverse.get(date) ?? null;
  };
}

/**
 * Alinea el resultado actual con el del otro período. `comparison` es `null` solo si el plan no
 * pide nada (`fetch` nulo).
 */
export function comparePeriod(
  input: CompareInput,
  current: Raw,
  comparison: Raw | null,
  plan: PeriodPlan,
): ComparedResult {
  const { context, path } = input;
  assertNoDateFilter(input, current);
  if (current.truncated || comparison?.truncated === true) {
    // Sobre una parte de las filas, un hueco no se distingue de lo que no llegó.
    throw comparisonProblem(path, "comparison_truncated");
  }
  const shaped = shapeCurrent(input, current);
  const layout = layoutOf(input, shaped);
  const dates = layout.dimensions.filter((d) => isTime(d.column.type));
  const [date, otherDate] = dates;
  if (otherDate !== undefined) {
    throw comparisonProblem(path, "date_dimension_ambiguous", { names: dates.map((d) => d.name) });
  }
  assertRangeColumn(input, date?.name);

  // Con parejas salteadas, solo esas fechas son la comparación: se filtran las filas de origen
  // antes de la forma, así los totales y las participaciones salen de ellas y de nada más.
  let source = comparison;
  const read = cachedReader(context.timezone);
  if (source !== null && plan.only !== null) {
    const only = plan.only;
    const found =
      date === undefined
        ? []
        : source.columns.flatMap((c, at) => (c.name === date.name ? [at] : []));
    const [at, again] = found;
    if (at === undefined || again !== undefined) {
      throw comparisonProblem(path, "calendar_not_contiguous");
    }
    source = {
      ...source,
      rows: source.rows.filter((row) => {
        const point = read(cell(row, at));
        return point !== null && only.has(point.date);
      }),
    };
  }

  const cut = shaped.restRow !== null || shaped.rows.length < shaped.rowsBeforeLimit;
  const { limit: _limit, ...unlimited } = input.request.shape ?? {};
  const wide: ShapeRequest = {
    ...input.request,
    ...(input.request.shape === undefined ? {} : { shape: unlimited }),
    // Las mismas columnas que salieron en el actual, y en el mismo orden.
    keep: shaped.columns.map((column) => column.name),
  };
  const other = source === null ? null : shapeResult(source, wide, context);
  const position = new Map(other?.columns.map((column, at) => [column.name, at]));
  const at = (name: string): number => position.get(name) ?? -1;

  if (date !== undefined) {
    const pointsIn = (rows: readonly Row[], column: number) =>
      rows.map((row) => {
        const value = cell(row, column);
        return { value, point: read(value) };
      });
    assertDatesOfRange(input, date.name, pointsIn(shaped.rows, date.at), plan.current);
    // Con parejas salteadas, las filas ya quedaron solo en las fechas del calendario.
    if (other !== null && plan.fetch !== null) {
      assertDatesOfRange(input, date.name, pointsIn(other.rows, at(date.name)), plan.fetch);
    }
  }

  // ¿La serie es por días? Solo si todo punto, de los dos lados, es el principio de su día.
  const dayStarts = (rows: readonly Row[], column: number): boolean =>
    rows.every((row) => read(cell(row, column))?.dayStart !== false);
  const byDay =
    date !== undefined &&
    dayStarts(shaped.rows, date.at) &&
    (other === null || dayStarts(other.rows, at(date.name)));

  /** La llave de una fila; con `pair`, la que tiene que tener su pareja. `null`: no tiene. */
  const keyOf = (
    values: readonly CommonValue[],
    pair: boolean,
  ): { key: string; comparedWith: string | null } | null => {
    let comparedWith: string | null = null;
    const parts: (string | null)[] = [];
    for (const [i, dimension] of layout.dimensions.entries()) {
      const value = values[i] ?? null;
      if (dimension !== date) {
        parts.push(valueKey(dimension.column.type, value));
        continue;
      }
      const point = read(value);
      if (point === null) {
        parts.push(null);
        continue;
      }
      const target = pair ? pairOf(point.date) : point.date;
      if (target === null) return null;
      if (pair) comparedWith = target;
      parts.push(timeKey(point, target, byDay));
    }
    return { key: JSON.stringify(parts), comparedWith };
  };

  /** La pareja de cada fecha se calcula una vez: una serie repite las suyas. */
  const known = new Map<string, string | null>();
  const pairOf = (day: string): string | null => {
    let pair = known.get(day);
    if (pair === undefined) {
      pair = plan.pairOf(day);
      known.set(day, pair);
    }
    return pair;
  };

  const comparisonRows = new Map<string, number>();
  const dimensionsOf = (row: Row, indexOf: (i: number) => number): CommonValue[] =>
    layout.dimensions.map((_, i) => cell(row, indexOf(i)));
  const otherDimension = (i: number): number => at(layout.dimensions[i]?.name ?? "");
  other?.rows.forEach((row, index) => {
    const own = keyOf(dimensionsOf(row, otherDimension), false);
    if (own === null) return;
    if (comparisonRows.has(own.key)) throw comparisonProblem(path, "duplicate_key");
    comparisonRows.set(own.key, index);
  });

  const compareRow = (
    row: Row,
    base: Row | undefined,
    from: (name: string) => number,
    skipped: ReadonlySet<string> = new Set(),
  ): ComparedValue[] =>
    layout.measures.map((measure) => {
      const value = cell(row, measure.at);
      if (measure.column.masked === true) return uncompared(value, "masked");
      if (skipped.has(measure.name)) return uncompared(value, "not_comparable");
      return compareValues(
        { type: measure.column.type, value },
        { type: measure.column.type, value: cell(base, from(measure.name)) },
      );
    });

  const matched = new Set<string>();
  const keptKeys = new Set<string>();
  const currentDimension = (i: number): number => layout.dimensions[i]?.at ?? -1;
  const rows: ComparedRow[] = shaped.rows.map((row, index) => {
    if (index === shaped.restRow) return { comparedWith: null, values: [] };
    const wanted = keyOf(dimensionsOf(row, currentDimension), true);
    if (wanted === null || other === null) {
      return {
        comparedWith: null,
        values: layout.measures.map((m) => uncompared(cell(row, m.at), "no_counterpart")),
      };
    }
    // La regla es uno a uno: dos filas buscan la misma pareja solo si sus dimensiones se repiten.
    if (keptKeys.has(wanted.key)) throw comparisonProblem(path, "duplicate_key");
    keptKeys.add(wanted.key);
    const found = comparisonRows.get(wanted.key);
    if (found !== undefined) matched.add(wanted.key);
    return {
      comparedWith: wanted.comparedWith,
      values: compareRow(row, found === undefined ? undefined : other.rows[found], at),
    };
  });

  const restRow = shaped.restRow;
  if (restRow !== null) {
    const row = shaped.rows[restRow] ?? [];
    rows[restRow] = {
      comparedWith: null,
      values:
        source === null
          ? layout.measures.map((m) => uncompared(cell(row, m.at), "no_counterpart"))
          : restValues(row, source),
    };
  }

  /** El resto del otro período: sus filas que no son de ninguno de los grupos que quedaron. */
  function restValues(row: Row, from: Raw): ComparedValue[] {
    const sources = layout.dimensions.map((d) => from.columns.findIndex((c) => c.name === d.name));
    const left = from.rows.filter((candidate) => {
      const own = keyOf(
        sources.map((index) => cell(candidate, index)),
        false,
      );
      return own === null || !keptKeys.has(own.key);
    });
    const shape = input.request.shape ?? {};
    const skipped = wholeResultCalculations(shape.calculated ?? []);
    const calculated = (shape.calculated ?? []).filter((c) => !skipped.has(c.name));
    const wanted = layout.measures.map((m) => m.name).filter((name) => !skipped.has(name));
    const total = shapeResult(
      { ...from, rows: left },
      {
        shape: {
          ...(shape.filters === undefined ? {} : { filters: shape.filters }),
          // Un solo grupo con todas. Hay que decirlo: solo con fórmulas, sin medidas, una forma sin
          // agrupar va fila por fila, y ahí un resumen no vale.
          groupBy: [],
          ...(shape.measures === undefined ? {} : { measures: shape.measures }),
          ...(calculated.length === 0 ? {} : { calculated }),
        },
        slots: {},
        keep: wanted,
      },
      context,
    );
    return compareRow(
      row,
      total.rows[0],
      (name) => total.columns.findIndex((c) => c.name === name),
      skipped,
    );
  }

  const comparisonOnly: ComparisonOnlyRow[] = [];
  if (!cut && other !== null) {
    const currentDateOf = inverseOf(plan);
    for (const [key, index] of comparisonRows) {
      if (matched.has(key)) continue;
      const row = other.rows[index] ?? [];
      const keys = dimensionsOf(row, otherDimension);
      const dateAt = date === undefined ? -1 : layout.dimensions.indexOf(date);
      const point = dateAt === -1 ? null : read(keys[dateAt] ?? null);
      comparisonOnly.push({
        keys,
        currentDate: point === null ? null : currentDateOf(point.date),
        values: layout.measures.map((measure) =>
          measure.column.masked === true
            ? uncompared(null, "masked")
            : compareValues(
                { type: measure.column.type, value: null },
                { type: measure.column.type, value: cell(row, at(measure.name)) },
              ),
        ),
      });
    }
  }

  return {
    current: shaped,
    measures: layout.measures.map((m) => m.name),
    dimensions: layout.dimensions.map((d) => d.name),
    dateDimension: date?.name ?? null,
    rows,
    comparisonOnly,
  };
}
