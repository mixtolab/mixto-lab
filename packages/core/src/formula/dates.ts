/**
 * Las fechas de una fórmula: texto `AAAA-MM-DD`, sin hora ni zona. Un instante o una hora de reloj
 * se pasa antes a su día, con la zona de la configuración. Desde ahí todo es aritmética de días.
 */
import { AppError, isAppError } from "../errors";
import type { ZoneClock } from "../zone-clock";

const DAY_MS = 86_400_000;

export interface CalendarDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function partsOf(date: string): CalendarDay {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
    day: Number(date.slice(8, 10)),
  };
}

const daysInMonth = (year: number, month: number): number =>
  month === 2
    ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
      ? 29
      : 28
    : [4, 6, 9, 11].includes(month)
      ? 30
      : 31;

const pad = (value: number, length: number) => String(value).padStart(length, "0");

/** La fecha, o `null` si no existe (30 de febrero) o cae fuera de los años 0001 a 9999. */
export function dateOf(year: number, month: number, day: number): string | null {
  if (![year, month, day].every(Number.isInteger)) return null;
  if (year < 1 || year > 9999 || month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/** Días desde el 1970-01-01. */
export function dayNumberOf(date: string): number {
  const { year, month, day } = partsOf(date);
  const utc = new Date(0);
  // `Date.UTC` leería un año menor a 100 como del siglo veinte.
  utc.setUTCFullYear(year, month - 1, day);
  return Math.round(utc.getTime() / DAY_MS);
}

function dateOfNumber(days: number): string | null {
  const utc = new Date(days * DAY_MS);
  return Number.isNaN(utc.getTime())
    ? null
    : dateOf(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate());
}

export const FORMULA_PERIODS = ["day", "week", "month", "quarter", "year"] as const;
export type FormulaPeriod = (typeof FORMULA_PERIODS)[number];

/** Cuántos días van desde el primero de la semana: 0 a 6. `firstDay`: 1 lunes … 7 domingo. */
export function daysIntoWeek(date: string, firstDay: number): number {
  // El 1970-01-01 fue jueves (4).
  return (((dayNumberOf(date) + 4 - firstDay) % 7) + 7) % 7;
}

export function periodStart(date: string, period: FormulaPeriod, firstDay: number): string | null {
  const { year, month } = partsOf(date);
  switch (period) {
    case "day":
      return date;
    case "week":
      return dateOfNumber(dayNumberOf(date) - daysIntoWeek(date, firstDay));
    case "month":
      return dateOf(year, month, 1);
    case "quarter":
      return dateOf(year, month - ((month - 1) % 3), 1);
    case "year":
      return dateOf(year, 1, 1);
  }
}

const MONTHS: Readonly<Partial<Record<FormulaPeriod, number>>> = { month: 1, quarter: 3, year: 12 };

/** Suma períodos. Un 31 de enero más un mes es el último día de febrero. */
export function addPeriods(date: string, count: number, period: FormulaPeriod): string | null {
  const months = MONTHS[period];
  if (months === undefined) {
    return dateOfNumber(dayNumberOf(date) + count * (period === "week" ? 7 : 1));
  }
  const { year, month, day } = partsOf(date);
  const total = year * 12 + (month - 1) + count * months;
  const [newYear, newMonth] = [Math.floor(total / 12), (((total % 12) + 12) % 12) + 1];
  if (newYear < 1 || newYear > 9999) return null;
  return dateOf(newYear, newMonth, Math.min(day, daysInMonth(newYear, newMonth)));
}

/**
 * Cuántos comienzos de período hay entre las dos fechas: del 31 de enero al 1 de febrero hay un
 * mes. Negativo si la segunda va antes.
 */
export function periodsBetween(
  from: string,
  to: string,
  period: FormulaPeriod,
  firstDay: number,
): number {
  if (period === "day") return dayNumberOf(to) - dayNumberOf(from);
  if (period === "week") {
    const start = (date: string) => dayNumberOf(date) - daysIntoWeek(date, firstDay);
    return (start(to) - start(from)) / 7;
  }
  const months = MONTHS[period] ?? 1;
  const index = (date: string) => {
    const { year, month } = partsOf(date);
    return Math.floor((year * 12 + month - 1) / months);
  };
  return index(to) - index(from);
}

/**
 * El día y la hora de un `datetime`: con `Z` es un instante y se lee en la zona; sin ella, no. `null`
 * si en esa zona cae fuera de los años 0001 a 9999: `9999-12-31T23:59:59Z` suele ser "sin término".
 */
export function clockReading(
  value: string,
  zone: ZoneClock,
): { date: string; hour: number } | null {
  if (!value.endsWith("Z")) return { date: value.slice(0, 10), hour: Number(value.slice(11, 13)) };
  const instant = Date.parse(value);
  if (Number.isNaN(instant)) throw new AppError("internal", "A datetime value is not valid");
  try {
    return {
      date: zone.dateAt(instant),
      hour: new Date(zone.at(instant).wall).getUTCHours(),
    };
  } catch (error) {
    if (isAppError(error) && error.details?.reason === "date_out_of_range") return null;
    throw error;
  }
}
