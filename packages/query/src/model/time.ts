/**
 * El tiempo de un modelo (ADR 0225 y 0237): qué niveles se pueden pedir sobre una fecha, dónde
 * empieza cada período y cómo se le pide a la fuente que ponga cada fila en el suyo.
 *
 * La fuente no sabe de períodos ni de zonas: el motor calcula los bordes (con la zona del modelo y
 * el mismo lector que los widgets) y los escribe como un árbol de comparaciones. Así una fuente
 * que solo compara fechas agrupa por semana, mes fiscal o día de otra zona igual que el motor.
 * Lo que se escribe en el texto sale de aquí y se revisa antes: nunca un valor de quien pregunta.
 */
import type { SqlDialect } from "@mixto/connectors";
import { AppError, zoneClock } from "@mixto/core";
import type { DataModel, DataModelDateKind } from "@mixto/core/data-model";
import { addDays, dayNumber, isCalendarDate, isoWeekday } from "../dates";

export interface ModelCalendarRules {
  /** 1 lunes ... 7 domingo. */
  readonly weekStart: number;
  /** Mes en que parte el año, 1 a 12. */
  readonly yearStartMonth: number;
}

/** Cuántos bordes caben en una sentencia. Más días o períodos no se escriben. */
export const MODEL_MAX_PERIODS = 40_000;

const PERIOD_LEVELS = ["day", "week", "month", "quarter", "year"] as const;
export type PeriodLevel = (typeof PERIOD_LEVELS)[number];

export function isPeriodLevel(level: string): level is PeriodLevel {
  return (PERIOD_LEVELS as readonly string[]).includes(level);
}

/** Los niveles propios del calendario del modelo, del más general al más detallado. */
export function calendarLevels(model: DataModel): string[] {
  return model.time?.calendar?.levels.map((level) => level.name) ?? [];
}

/**
 * Si una tabla con un dato cada `grain` se puede cortar por `level`: cada período del nivel tiene
 * que contener períodos enteros de la tabla. Por hora no se corta en esta versión.
 */
export function canCut(model: DataModel, grain: string, level: string): boolean {
  if (level === "hour") return false;
  if (grain === level || grain === "hour" || grain === "day") return true;
  if (grain === "month") return level === "quarter" || level === "year";
  if (grain === "quarter") return level === "year";
  const own = calendarLevels(model);
  const at = own.indexOf(grain);
  // Un nivel propio se compone de los de abajo: caben en él los que van antes en la lista.
  if (at >= 0) return own.indexOf(level) >= 0 && own.indexOf(level) < at;
  return false;
}

function monthStart(year: number, month: number): string {
  const shifted = year + Math.floor((month - 1) / 12);
  const inYear = ((((month - 1) % 12) + 12) % 12) + 1;
  if (shifted < 1 || shifted > 9999) {
    throw new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
      details: { reason: "date_out_of_range" },
    });
  }
  return `${String(shifted).padStart(4, "0")}-${String(inYear).padStart(2, "0")}-01`;
}

/** El primer día del período de `level` en que cae `day`. */
export function periodStart(day: string, level: PeriodLevel, rules: ModelCalendarRules): string {
  if (level === "day") return day;
  if (level === "week") return addDays(day, -((isoWeekday(day) - rules.weekStart + 7) % 7));
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  if (level === "month") return monthStart(year, month);
  // Meses que van desde que empezó el año del negocio.
  const into = (month - rules.yearStartMonth + 12) % 12;
  return monthStart(year, month - (level === "quarter" ? into % 3 : into));
}

/** El primer día del período siguiente al que empieza en `start`, o `null` si no se puede escribir. */
export function nextPeriod(start: string, level: PeriodLevel): string | null {
  if (start >= "9998-01-01") return null;
  if (level === "day") return addDays(start, 1);
  if (level === "week") return addDays(start, 7);
  const step = level === "month" ? 1 : level === "quarter" ? 3 : 12;
  return monthStart(Number(start.slice(0, 4)), Number(start.slice(5, 7)) + step);
}

// ── Lo que se escribe en el texto ──────────────────────────────────────────────────────

const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z?$/;

function typeName(dialect: SqlDialect, key: "date" | "datetime" | "instant"): string {
  const fallback = { date: "date", datetime: "timestamp", instant: "timestamp with time zone" };
  return dialect.parameterTypes?.[key] ?? fallback[key];
}

/** Una fecha escrita en la consulta. Solo lo que el motor calculó o leyó, con su forma revisada. */
export function dateLiteral(dialect: SqlDialect, day: string): string {
  if (!DATE_TEXT.test(day) || !isCalendarDate(day)) {
    throw new AppError("internal", "A date written in the query is not a calendar date");
  }
  return `CAST('${day}' AS ${typeName(dialect, "date")})`;
}

/** Una fecha y hora: con `Z`, un instante; sin ella, hora de reloj. */
export function datetimeLiteral(dialect: SqlDialect, value: string): string {
  if (!DATETIME_TEXT.test(value)) {
    throw new AppError("internal", "A time written in the query does not have its common form");
  }
  const key = value.endsWith("Z") ? "instant" : "datetime";
  return `CAST('${value}' AS ${typeName(dialect, key)})`;
}

/** El primer momento de un día: para un instante, en la zona del modelo. */
export function dayStartLiteral(
  dialect: SqlDialect,
  day: string,
  kind: DataModelDateKind,
  zone: string,
): string {
  if (kind === "local") return datetimeLiteral(dialect, `${day}T00:00:00`);
  const start = new Date(zoneClock(zone).startOfDay(dayNumber(day))).toISOString();
  return datetimeLiteral(dialect, start);
}

/** El día en que cae un valor leído de la fuente (`date`, o `datetime` local o instante). */
export function localDayOf(value: string, kind: DataModelDateKind, zone: string): string {
  if (kind === "local" || value.length === 10) return value.slice(0, 10);
  return zoneClock(zone).dateAt(new Date(value).getTime());
}

/** Cada tramo con lo suyo: uno más que los bordes que los separan, y el primero y el último no tienen fin. */
export function labelTree(x: string, bounds: readonly string[], labels: readonly string[]): string {
  const node = (from: number, to: number): string => {
    if (to - from === 1) return labels[from] ?? "NULL";
    const middle = (from + to) >> 1;
    return `CASE WHEN ${x} < ${bounds[middle - 1]} THEN ${node(from, middle)} ELSE ${node(middle, to)} END`;
  };
  return node(0, labels.length);
}

/**
 * La expresión que da, para el valor `x`, la etiqueta del tramo en que cae: `labels[i]` si
 * `bounds[i] <= x < bounds[i + 1]`. Nulo para un nulo y para lo que cae fuera de los bordes; lo
 * de fuera cumple la condición `outside`. Es un árbol: cada fila hace un puñado de comparaciones, haya los
 * tramos que haya.
 */
export function bucketExpression(
  x: string,
  bounds: readonly string[],
  labels: readonly string[],
): { readonly value: string; readonly outside: string } {
  // Sin ningún valor al preguntar por el rango no hay bordes: cualquiera que aparezca quedó fuera.
  // El nulo dice su tipo: solo, una fuente lo lee como texto y no lo compara con una fecha.
  const none = { value: "CAST(NULL AS date)", outside: `${x} IS NOT NULL` };
  if (labels.length === 0 && bounds.length === 0) return none;
  if (bounds.length !== labels.length + 1) {
    throw new AppError("internal", "Every period needs its two bounds");
  }
  const first = bounds[0];
  const last = bounds.at(-1);
  if (labels.length === 0 || first === undefined || last === undefined) return none;
  const beyond = `${x} < ${first} OR ${x} >= ${last}`;
  return {
    value: `CASE WHEN ${x} IS NULL OR ${beyond} THEN NULL ELSE ${labelTree(x, bounds.slice(1, -1), labels)} END`,
    outside: beyond,
  };
}

/** Los días entre dos, los dos incluidos. */
export function daysBetween(from: string, to: string): string[] {
  const first = dayNumber(from);
  const count = dayNumber(to) - first + 1;
  if (count > MODEL_MAX_PERIODS) throw tooLongError();
  return Array.from({ length: Math.max(0, count) }, (_, i) => addDays(from, i));
}

export function tooLongError(): AppError {
  return new AppError("validation_failed", "The dates of the data span too many periods", {
    details: { reason: "date_span_too_long", max: MODEL_MAX_PERIODS },
  });
}
