/**
 * Fechas e instantes con enteros. Una fecha civil es el número de días desde 1970-01-01 y un
 * instante, los minutos desde ese mismo comienzo en UTC.
 *
 * La hora local y sus cambios salen de una regla que se entrega como configuración
 * (`ClockRule`), no de la base de zonas horarias del equipo: esa base cambia con la versión de
 * Node, y con ella cambiarían los datos de una misma semilla. El producto no fija ninguna zona.
 */

export const MINUTES_PER_DAY = 1440;

/** El día número de una fecha civil (calendario gregoriano). */
export function dayNumber(year: number, month: number, day: number): number {
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

export interface CivilDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function civilDate(day: number): CivilDate {
  const date = new Date(day * 86_400_000);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

const two = (value: number): string => String(value).padStart(2, "0");

export function formatDate(day: number): string {
  const { year, month, day: dayOfMonth } = civilDate(day);
  return `${year}-${two(month)}-${two(dayOfMonth)}`;
}

/** Lee `AAAA-MM-DD`. Rechaza una fecha que no existe, como el 30 de febrero. */
export function parseDate(text: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) {
    const day = dayNumber(Number(match[1]), Number(match[2]), Number(match[3]));
    if (formatDate(day) === text) return day;
  }
  throw new Error(`Fecha no válida: "${text}" (se espera AAAA-MM-DD)`);
}

export function formatInstant(minutes: number): string {
  const day = Math.floor(minutes / MINUTES_PER_DAY);
  const rest = minutes - day * MINUTES_PER_DAY;
  return `${formatDate(day)}T${two(Math.floor(rest / 60))}:${two(rest % 60)}:00Z`;
}

/** Lee un instante `AAAA-MM-DDTHH:MM:00Z`, con precisión de minuto. */
export function parseInstant(text: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):00Z$/.exec(text);
  if (match) {
    const hour = Number(match[2]);
    const minute = Number(match[3]);
    if (hour < 24 && minute < 60) {
      return parseDate(match[1] ?? "") * MINUTES_PER_DAY + hour * 60 + minute;
    }
  }
  throw new Error(`Instante no válido: "${text}" (se espera AAAA-MM-DDTHH:MM:00Z)`);
}

/** 0 es lunes y 6, domingo. El 1970-01-01 fue jueves. */
export function weekday(day: number): number {
  return (((day + 3) % 7) + 7) % 7;
}

export function lastDayOfMonth(year: number, month: number): number {
  return dayNumber(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1) - 1;
}

/** El día número del `n`-ésimo `dayOfWeek` del mes. Con `n` = -1, el último. */
export function nthWeekday(year: number, month: number, dayOfWeek: number, n: number): number {
  if (n === -1) {
    const last = lastDayOfMonth(year, month);
    return last - ((weekday(last) - dayOfWeek + 7) % 7);
  }
  const first = dayNumber(year, month, 1);
  return first + ((dayOfWeek - weekday(first) + 7) % 7) + (n - 1) * 7;
}

/** El momento del año en que se cambia la hora, escrito en la hora local de antes del cambio. */
export interface ClockChange {
  readonly month: number;
  /** El primero (1) a cuarto (4) de ese día de la semana en el mes, o el último (-1). */
  readonly week: 1 | 2 | 3 | 4 | -1;
  /** 0 es lunes y 6, domingo. */
  readonly weekday: number;
  /** De 1 a 4: así la fecha local nunca retrocede ni se salta un día entero. */
  readonly hour: number;
}

export interface ClockRule {
  /** Minutos que se suman a UTC para tener la hora local, fuera del horario de verano. */
  readonly offsetMinutes: number;
  readonly daylight?: {
    readonly offsetMinutes: number;
    readonly starts: ClockChange;
    readonly ends: ClockChange;
  };
}

export interface Clock {
  /** El desfase que rige en un instante, en minutos. */
  offsetAt(instant: number): number;
  /** El instante en que empieza una fecha local. */
  dayStart(day: number): number;
  /** La fecha y la hora locales de un instante. */
  local(instant: number): { readonly day: number; readonly hour: number };
}

export function createClock(rule: ClockRule): Clock {
  const daylight = rule.daylight;
  const changeAt = (year: number, change: ClockChange, offsetBefore: number): number =>
    nthWeekday(year, change.month, change.weekday, change.week) * MINUTES_PER_DAY +
    change.hour * 60 -
    offsetBefore;

  const offsetAt = (instant: number): number => {
    if (!daylight) return rule.offsetMinutes;
    const { year } = civilDate(Math.floor((instant + rule.offsetMinutes) / MINUTES_PER_DAY));
    const starts = changeAt(year, daylight.starts, rule.offsetMinutes);
    const ends = changeAt(year, daylight.ends, daylight.offsetMinutes);
    const inside =
      starts < ends ? instant >= starts && instant < ends : instant >= starts || instant < ends;
    return inside ? daylight.offsetMinutes : rule.offsetMinutes;
  };

  const local = (instant: number): { day: number; hour: number } => {
    const minutes = instant + offsetAt(instant);
    const day = Math.floor(minutes / MINUTES_PER_DAY);
    return { day, hour: Math.floor((minutes - day * MINUTES_PER_DAY) / 60) };
  };

  const dayStart = (day: number): number => {
    // Los cambios van entre la 1 y las 4: a medianoche local rige un solo desfase.
    const candidate = day * MINUTES_PER_DAY - rule.offsetMinutes;
    return day * MINUTES_PER_DAY - offsetAt(candidate - 60);
  };

  return { offsetAt, local, dayStart };
}
