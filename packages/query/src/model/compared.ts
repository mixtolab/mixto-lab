/**
 * El período con que se compara una pregunta a un modelo (ADR 0162 y 0255): de qué rango sale, qué rango se
 * le pide a la fuente y con qué día actual se junta cada día del otro período.
 *
 * Las filas del otro período se leen como si hubieran pasado el día con que se comparan: así un corte por
 * día, semana, mes o nivel de un calendario propio cae en la misma fila de la respuesta, y un filtro del
 * calendario mira los mismos días en los dos. Nada más se mueve: el permiso, la vigencia de una relación y la
 * tasa de cambio son los del día verdadero de la fila.
 */
import type { CommonType, SqlDialect } from "@mixto/connectors";
import type { DataModelDateKind } from "@mixto/core/data-model";
import { type PeriodPlan, planCalendar, planShift } from "../compare";
import type { CalendarAlignment, ShiftRule } from "../compare-dates";
import { addDays, type DateRange, dayNumber, isCalendarDate, rangeLength } from "../dates";
import type { DayOf } from "./engine-context";
import { questionError } from "./errors";
import type { Prepared } from "./prepare";
import {
  bucketExpression,
  dateLiteral,
  dayStartLiteral,
  daysBetween,
  labelTree,
  type ModelCalendarRules,
  type PeriodLevel,
  periodStart,
} from "./time";

/** Una regla de comparación guardada, ya leída para el rango que se compara. */
export type ModelComparisonRule =
  | ShiftRule
  | { readonly kind: "calendar"; readonly alignment: CalendarAlignment };

/** Cómo cae un día del otro período en un corte: el período de `level`, o el día con que se compara. */
export type ComparedLevel = PeriodLevel | null;

export interface ComparedPeriod {
  readonly current: DateRange;
  /** Lo que se le pide a la fuente. `null`: ninguna fecha tiene con qué compararse. */
  readonly fetch: DateRange | null;
  /** El período actual todavía no termina. */
  readonly inProgress: boolean;
  readonly unpaired: {
    /** Fechas del rango que no tienen con qué compararse: el 29 de febrero contra un año sin él. */
    readonly current: readonly string[];
    /** Fechas del otro período que no se comparan con ninguna: del 29 al 31 de enero contra febrero. */
    readonly compared: readonly string[];
  };
  /** Solo cuentan los días que son pareja de alguno: un calendario con parejas salteadas. */
  readonly onlyPaired: boolean;
  /** El día actual de cada día del otro período. */
  readonly exact: ReadonlyMap<string, string>;
  /** Lo mismo, con los días que sobran al final de un mes puestos en su último día. */
  readonly near: ReadonlyMap<string, string>;
}

/** Los niveles hechos de meses enteros: ahí un mes se compara entero, tenga los días que tenga. */
const OF_MONTHS: ReadonlySet<string> = new Set(["month", "quarter", "year"]);

/** Si un corte de ese nivel deja fuera los días que no se comparan con ninguno. */
export const dropsUnpaired = (level: ComparedLevel): boolean =>
  level === null || !OF_MONTHS.has(level);

/** El rango de días que pide la pregunta en la fecha común. Hace falta con principio y fin. */
function questionRange({ model, question }: Prepared): DateRange {
  const field = model.time?.dimension ?? "";
  let from: string | null = null;
  let to: string | null = null;
  const since = (day: string) => {
    if (from === null || day > from) from = day;
  };
  const until = (day: string) => {
    if (to === null || day < to) to = day;
  };
  const refuse = (): never => {
    throw questionError("date_filter_not_comparable", { field });
  };
  const day = (value: unknown): string => (isCalendarDate(value) ? value : refuse());
  for (const filter of question.filters) {
    if (filter.field !== field) continue;
    switch (filter.op) {
      case "eq":
        since(day(filter.value));
        until(day(filter.value));
        break;
      case "gte":
        since(day(filter.value));
        break;
      case "gt":
        since(addDays(day(filter.value), 1));
        break;
      case "lte":
        until(day(filter.value));
        break;
      case "lt":
        until(addDays(day(filter.value), -1));
        break;
      case "between":
        since(day(filter.value[0]));
        until(day(filter.value[1]));
        break;
      default:
        // Una lista de días sueltos, o todos menos uno, no es un período que se pueda mover.
        refuse();
    }
  }
  if (from === null || to === null) throw questionError("range_not_chosen", { field });
  return { from, to };
}

async function planFor(prepared: Prepared, current: DateRange): Promise<PeriodPlan> {
  const { question, input } = prepared;
  const { compare } = question;
  switch (compare?.kind) {
    case "previous_period":
      return planShift(compare, current);
    case "previous_year":
      return planShift({ kind: "shift", amount: 1, unit: "year" }, current);
    case "shift":
      return planShift(compare, current);
    case "rule": {
      const rule = await input.comparisonRule(compare.name, current);
      if (rule === null) throw questionError("rule_not_found", { name: compare.name });
      return rule.kind === "shift"
        ? planShift(rule, current)
        : planCalendar(rule.alignment, current);
    }
    default:
      throw questionError("invalid_question");
  }
}

/** El período de comparación de la pregunta, o `null` si no compara. `today`: en la zona del modelo. */
export async function comparedPeriod(
  prepared: Prepared,
  today: string,
): Promise<ComparedPeriod | null> {
  if (prepared.question.compare === null) return null;
  const current = questionRange(prepared);
  // Un rango al revés no tiene ningún día: tampoco con qué compararse.
  const empty = rangeLength(current) < 1;
  // Antes de recorrer los días: que quepan.
  const days = empty ? [] : daysBetween(current.from, current.to);
  const plan = empty ? null : await planFor(prepared, current);
  const fetch = plan?.fetch ?? null;

  const exact = new Map<string, string>();
  const alone: string[] = [];
  for (const day of days) {
    const pair = plan?.pairOf(day) ?? null;
    if (pair === null) alone.push(day);
    else exact.set(pair, day);
  }
  const near = new Map(exact);
  const left: string[] = [];
  let last: string | null = null;
  for (const day of fetch === null ? [] : daysBetween(fetch.from, fetch.to)) {
    const pair = exact.get(day);
    if (pair !== undefined) {
      last = pair;
      continue;
    }
    // Con parejas salteadas, los días de en medio no son parte de la comparación.
    if (plan?.only !== null) continue;
    left.push(day);
    // Al correr por meses solo sobran días al final de uno, detrás de los que sí tienen pareja.
    if (last !== null) near.set(day, last);
  }
  return {
    current,
    fetch,
    inProgress: current.from <= today && today <= current.to,
    unpaired: { current: alone, compared: left },
    onlyPaired: (plan?.only ?? null) !== null,
    exact,
    near,
  };
}

/** El día actual que lleva en un corte un día del otro período, o `null` si no va en ninguno. */
function placed(
  period: ComparedPeriod,
  level: ComparedLevel,
  rules: ModelCalendarRules | null,
): (day: string) => string | null {
  const pairs = dropsUnpaired(level) ? period.exact : period.near;
  return (day) => {
    const pair = pairs.get(day);
    if (pair === undefined) return null;
    return level === null || rules === null ? pair : periodStart(pair, level, rules);
  };
}

/** Los valores del corte que tienen algún día con que compararse. */
export function comparedLabels(
  period: ComparedPeriod,
  level: ComparedLevel,
  rules: ModelCalendarRules | null,
): ReadonlySet<string> {
  const at = placed(period, level, rules);
  const pairs = dropsUnpaired(level) ? period.exact : period.near;
  return new Set([...pairs.keys()].flatMap((day) => at(day) ?? []));
}

/**
 * Si los períodos de una tabla con un dato cada `grain` se comparan enteros: cada período del otro lado
 * tiene que caer, completo, en uno solo de este. Un mes contra siete días atrás no.
 */
export function keepsGrain(
  period: ComparedPeriod,
  grain: string,
  rules: ModelCalendarRules | null,
): boolean {
  if (grain === "day" || grain === "hour" || period.fetch === null) return true;
  if (rules === null || !(["week", "month", "quarter", "year"] as string[]).includes(grain)) {
    return false;
  }
  const level = grain as PeriodLevel;
  return daysBetween(period.fetch.from, period.fetch.to).every((day) => {
    const own = period.near.get(day);
    const start = period.near.get(periodStart(day, level, rules));
    return own !== undefined && start !== undefined && periodStart(own, level, rules) === start;
  });
}

/** Una fecha de la fuente, corrida tantos días. `null`: la fuente no dice cómo se escribe. */
function shifted(dialect: SqlDialect): ((date: string, days: number) => string) | null {
  const { whole, add_days: add } = dialect.formulas ?? {};
  if (whole === undefined || add === undefined) return null;
  return (date, days) => {
    const count = whole.replaceAll("{0}", () => `(${days})`);
    return add.replace(/\{([01])\}/g, (_, hole) => (hole === "0" ? date : count));
  };
}

/** La fecha de las filas del otro período, como la entrega la fuente. */
export interface RawDate {
  readonly type: CommonType;
  readonly kind: DataModelDateKind;
  /** El primer y el último día con filas al preguntar, o `null` si no había: fuera de ellos no se escribe nada. */
  readonly within: readonly [string, string] | null;
}

/** Los días que se escriben: los del otro período que además tienen filas. Ninguno si termina antes de empezar. */
function written(fetch: DateRange | null, within: RawDate["within"]): DateRange {
  if (fetch === null || within === null) return { from: "9999-12-31", to: "0001-01-01" };
  const [first, last] = within;
  const [, from = first] = [first, fetch.from].sort();
  const [to = last] = [last, fetch.to].sort();
  return { from, to };
}

/** Cómo se lee la fecha de una fila para saber su día, y desde dónde empieza cada día escrito igual que ella. */
function dayReader(dialect: SqlDialect, zone: string, { type, kind }: RawDate) {
  const instant = type === "datetime" && kind === "instant";
  const named = dialect.parameterTypes?.date ?? "date";
  return {
    x: (ref: string) => (type === "datetime" && !instant ? `CAST(${ref} AS ${named})` : ref),
    bound: (day: string) =>
      instant ? dayStartLiteral(dialect, day, "instant", zone) : dateLiteral(dialect, day),
  };
}

/**
 * Una expresión sobre la fecha de una fila del otro período: `write` de lo que `at` dice de su día. Los días
 * seguidos con lo mismo van en un solo tramo. Se escriben solo los que tienen filas, porque un rango de décadas
 * sobre dos años de datos serían miles de tramos vacíos; `outside` dice si llegó una fila que quedó fuera.
 */
function byRuns<T extends string | number>(
  dialect: SqlDialect,
  zone: string,
  { fetch }: ComparedPeriod,
  raw: RawDate,
  at: (day: string) => T | null,
  write: (value: T, date: string) => string,
): DayOf {
  const starts: string[] = [];
  const values: (T | null)[] = [];
  const { from, to } = written(fetch, raw.within);
  const days = from > to ? [] : daysBetween(from, to);
  for (const day of days) {
    const value = at(day);
    if (values.length > 0 && values.at(-1) === value) continue;
    starts.push(day);
    values.push(value);
  }
  const { x: read, bound } = dayReader(dialect, zone, raw);
  const bounds = [...starts, ...(days.length === 0 ? [] : [addDays(to, 1)])].map(bound);
  const named = dialect.parameterTypes?.date ?? "date";
  return (ref) => {
    const x = read(ref);
    const labels = values.map((value) =>
      value === null ? `CAST(NULL AS ${named})` : write(value, x),
    );
    const { value, outside } = bucketExpression(x, bounds, labels);
    // Sin período con que comparar no se lee ninguna fila, y ninguna puede haber quedado fuera.
    return { value, outside: fetch === null ? null : outside };
  };
}

/**
 * Cómo se escribe, para la fuente, en qué corte cae una fecha del otro período. Por día se escribe cuántos
 * días se corre, y no cada día: una condición por día se copia en cada lugar que la usa, y una fuente que
 * compila sus consultas tarda más en prepararla que en sumar. Un instante no se corre: su día lo dicen los
 * bordes de la zona del modelo, como en todo corte por día.
 */
export function comparedDay(
  dialect: SqlDialect,
  zone: string,
  period: ComparedPeriod,
  raw: RawDate,
  level: ComparedLevel,
  rules: ModelCalendarRules | null,
): DayOf {
  const at = placed(period, level, rules);
  const shift = shifted(dialect);
  const instant = raw.type === "datetime" && raw.kind === "instant";
  if (shift === null || instant || (level !== null && level !== "day")) {
    return byRuns(dialect, zone, period, raw, at, (day) => dateLiteral(dialect, day));
  }
  const days = (day: string) => {
    const pair = at(day);
    return pair === null ? null : dayNumber(pair) - dayNumber(day);
  };
  return byRuns(dialect, zone, period, raw, days, (count, date) => shift(date, count));
}

/**
 * Uno en las filas que se comparan con algún día, y cero en las demás. `null` si todos los días tienen pareja.
 * Los que no la tienen se escriben solo si tienen filas (`value` es `null` si ninguno): una fila de otro día
 * llegó después de preguntar por el rango, y `outside` la marca.
 */
export function hasPair(
  dialect: SqlDialect,
  zone: string,
  period: ComparedPeriod,
  raw: RawDate,
): ((ref: string) => { readonly value: string | null; readonly outside: string | null }) | null {
  const { fetch } = period;
  if (fetch === null || daysBetween(fetch.from, fetch.to).every((day) => period.exact.has(day))) {
    return null;
  }
  const { from, to } = written(fetch, raw.within);
  const starts: string[] = [];
  const values = ["1"];
  for (const day of from > to ? [] : [...daysBetween(from, to), addDays(to, 1)]) {
    const value = day > to || period.exact.has(day) ? "1" : "0";
    if (values.at(-1) === value) continue;
    starts.push(day);
    values.push(value);
  }
  const { x: read, bound } = dayReader(dialect, zone, raw);
  const bounds = starts.map(bound);
  const ends = [from, addDays(to, 1)].map(bound);
  return (ref) => {
    const x = read(ref);
    return {
      value: starts.length === 0 ? null : labelTree(x, bounds, values),
      outside: from > to ? `${x} IS NOT NULL` : `${x} < ${ends[0]} OR ${x} >= ${ends[1]}`,
    };
  };
}
