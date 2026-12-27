/**
 * Fechas de calendario para los parámetros: qué día es hoy en la zona horaria del espacio de
 * trabajo, y los rangos relativos (hoy, ayer, últimos N días, semana, mes y año en curso, y el
 * período anterior de igual largo) resueltos a dos fechas concretas.
 *
 * Una fecha de calendario es un texto `AAAA-MM-DD`, sin hora ni zona. La zona horaria solo
 * cuenta para saber qué día es hoy: desde ahí todo es aritmética de días, así que un cambio de
 * hora no corre ningún rango. La zona no se fija aquí: llega con el contexto de cada consulta.
 */
import { AppError, type DATE_PRESETS, type RANGE_PRESETS, zoneClock } from "@mixto/core";

const DAY_MS = 86_400_000;
const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Una fecha que existe, entre los años 0001 y 9999, en la forma `AAAA-MM-DD`. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE_TEXT.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function utcDate(year: number, month: number, day: number): Date {
  const date = new Date(0);
  // `setUTCFullYear` no lee un año menor a 100 como del siglo veinte.
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

/** Días desde el 1970-01-01 hasta la fecha. Negativo antes de esa fecha. */
export function dayNumber(date: string): number {
  if (!isCalendarDate(date)) {
    throw new AppError("internal", "A calendar date must be YYYY-MM-DD between 0001 and 9999");
  }
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return Math.round(utcDate(year, month, day).getTime() / DAY_MS);
}

/**
 * La fecha de un número de día. Una fecha fuera de los años 0001 a 9999 no se puede escribir:
 * es un error de quien pide, no del motor.
 */
export function fromDayNumber(days: number): string {
  const date = new Date(days * DAY_MS);
  const year = date.getUTCFullYear();
  if (!Number.isFinite(days) || Number.isNaN(year) || year < 1 || year > 9999) {
    throw new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
      details: { reason: "date_out_of_range" },
    });
  }
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(year, 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function addDays(date: string, days: number): string {
  return fromDayNumber(dayNumber(date) + days);
}

/** Día de la semana como en ISO 8601: 1 lunes ... 7 domingo. */
export function isoWeekday(date: string): number {
  // El 1970-01-01 fue jueves (4).
  return ((((dayNumber(date) + 3) % 7) + 7) % 7) + 1;
}

/** Qué día es en una zona horaria en un instante dado. */
export function calendarDateIn(timezone: string, instant: Date): string {
  return calendarDayIn(timezone)(instant);
}

/**
 * Lo mismo, para preguntar muchas veces en la misma zona: armar el lector es lo caro. Lo usa el
 * motor de forma, que mira el día de cada fila (ADR 0160). Lee la zona con el lector de
 * `@mixto/core` (ADR 0187): una zona que no existe es `invalid_timezone`, y un instante fuera de los
 * años 0001 a 9999 en esa zona, o uno que `Date` no puede contar, `date_out_of_range`.
 */
export function calendarDayIn(timezone: string): (instant: Date) => string {
  const clock = zoneClock(timezone);
  return (instant) => clock.dateAt(instant.getTime());
}

// ── Fechas y rangos relativos ──────────────────────────────────────────────────────────

/** Fechas relativas a hoy. La lista es la de la declaración, en `@mixto/core`. */
export type DatePreset = (typeof DATE_PRESETS)[number];

/**
 * Rangos relativos a hoy:
 * - `today`, `yesterday`: un solo día.
 * - `last_days`: los últimos N días, hoy incluido.
 * - `this_week`, `this_month`, `this_year`: el período de calendario en curso, entero.
 *
 * La lista es la de la declaración, en `@mixto/core`.
 */
export type RangePreset = (typeof RANGE_PRESETS)[number];

export interface DateRange {
  /** Primer día, incluido. */
  readonly from: string;
  /** Último día, incluido. */
  readonly to: string;
}

/** Lo que hace falta para resolver una fecha relativa: qué día es hoy y cómo se cuenta. */
export interface CalendarContext {
  /** Hoy, en la zona horaria del espacio de trabajo. */
  readonly today: string;
  /** Primer día de la semana: 1 lunes ... 7 domingo. */
  readonly weekStart: number;
}

export function resolveDatePreset(preset: DatePreset, calendar: CalendarContext): string {
  return preset === "today" ? calendar.today : addDays(calendar.today, -1);
}

export interface RangePresetRequest {
  readonly preset: RangePreset;
  /** Solo con `last_days`: cuántos días, de 1 en adelante. */
  readonly days: number | null;
  /** El período anterior de igual largo en vez del actual. */
  readonly previous: boolean;
}

/**
 * Resuelve un rango relativo a dos fechas concretas.
 *
 * El período anterior equivalente: para un día, el día antes; para los últimos N días, los N
 * días anteriores a esos; para una semana, mes o año, el de calendario anterior entero.
 */
export function resolveRangePreset(
  request: RangePresetRequest,
  calendar: CalendarContext,
): DateRange {
  const { today } = calendar;
  const shiftDays = (range: DateRange, days: number): DateRange => ({
    from: addDays(range.from, days),
    to: addDays(range.to, days),
  });
  switch (request.preset) {
    case "today":
    case "yesterday": {
      const day = resolveDatePreset(request.preset, calendar);
      return shiftDays({ from: day, to: day }, request.previous ? -1 : 0);
    }
    case "last_days": {
      const days = request.days;
      if (days === null || !Number.isSafeInteger(days) || days < 1) {
        throw new AppError("validation_failed", "A range of the last days needs how many days", {
          details: { reason: "invalid_days" },
        });
      }
      const range = { from: addDays(today, 1 - days), to: today };
      return shiftDays(range, request.previous ? -days : 0);
    }
    case "this_week": {
      const back = (isoWeekday(today) - calendar.weekStart + 7) % 7;
      const from = addDays(today, -back - (request.previous ? 7 : 0));
      return { from, to: addDays(from, 6) };
    }
    case "this_month": {
      let [year, month] = today.split("-").map(Number) as [number, number];
      if (request.previous) {
        month -= 1;
        if (month === 0) {
          month = 12;
          year -= 1;
        }
      }
      const first = monthStart(year, month);
      return { from: first, to: addDays(first, daysInMonth(year, month) - 1) };
    }
    case "this_year": {
      const year = Number(today.slice(0, 4)) - (request.previous ? 1 : 0);
      const from = monthStart(year, 1);
      return { from, to: addDays(monthStart(year, 12), 30) };
    }
  }
}

function monthStart(year: number, month: number): string {
  if (year < 1 || year > 9999) {
    throw new AppError("validation_failed", "The date falls outside the years 0001 to 9999", {
      details: { reason: "date_out_of_range" },
    });
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
}

/** Cuántos días tiene un rango, contando los dos extremos. */
export function rangeLength(range: DateRange): number {
  return dayNumber(range.to) - dayNumber(range.from) + 1;
}
