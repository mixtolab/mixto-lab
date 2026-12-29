/**
 * Las cuentas de un calendario sobre días sin hora (`aaaa-mm-dd`): no hay zona horaria que aplicar,
 * porque un día del calendario es el mismo en todas (ADR 0187). Todo pasa por `Date.UTC` y se lee
 * en UTC; nunca en la zona del navegador.
 */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/** El número del día desde el 1-1-1970, o `null` si el texto no es un día que exista. */
export function dayNumber(day: string): number | null {
  const match = DAY.exec(day);
  if (!match) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, date);
  const back = new Date(time);
  // El 31 de febrero no existe: `Date.UTC` lo pasaría a marzo.
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1) return null;
  if (back.getUTCDate() !== date) return null;
  return time / MS_PER_DAY;
}

/** El día de un número, como `aaaa-mm-dd`. */
export function dayText(number: number): string {
  return new Date(number * MS_PER_DAY).toISOString().slice(0, 10);
}

export function isDay(value: string): boolean {
  return dayNumber(value) !== null;
}

/** `day` más `count` días. */
export function addDays(day: string, count: number): string {
  const number = dayNumber(day);
  return number === null ? day : dayText(number + count);
}

/** El mismo día `count` meses después; si ese mes es más corto, su último día. */
export function addMonths(day: string, count: number): string {
  const number = dayNumber(day);
  if (number === null) return day;
  const date = new Date(number * MS_PER_DAY);
  const target = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, 1);
  const first = new Date(target);
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return dayText(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(date.getUTCDate(), last)) /
      MS_PER_DAY,
  );
}

/** El primer día del mes de `day`. */
export function monthStart(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

/**
 * El día de la semana de 1 (lunes) a 7 (domingo), la misma cuenta que `weekStart` en los ajustes
 * del espacio.
 */
export function weekday(day: string): number {
  const number = dayNumber(day) ?? 0;
  // El 1-1-1970 fue jueves (4).
  return ((((number + 3) % 7) + 7) % 7) + 1;
}

/** El primer día de la semana de `day`, con la semana que empieza en `weekStart` (1 a 7). */
export function weekStartOf(day: string, weekStart: number): string {
  const back = (weekday(day) - weekStart + 7) % 7;
  return addDays(day, -back);
}

/**
 * El número de la semana de `day` dentro de su año, con la semana que empieza en `weekStart`. La
 * semana es del año en que caen la mayoría de sus días, y la 1 es la primera así. Con la semana
 * que empieza el lunes es la de ISO 8601.
 */
export function weekNumber(day: string, weekStart: number): number {
  // El cuarto día de la semana dice de qué año es: con él caen cuatro de sus siete días.
  const middle = addDays(weekStartOf(day, weekStart), 3);
  const first = dayNumber(`${middle.slice(0, 4)}-01-01`) ?? 0;
  return Math.floor(((dayNumber(middle) ?? 0) - first) / 7) + 1;
}

/**
 * Los días que muestra la hoja de un mes: semanas enteras, desde la que contiene el día 1 hasta la
 * que contiene el último. Son 4, 5 o 6 semanas, según el mes y el día en que empieza la semana.
 */
export function monthWeeks(month: string, weekStart: number): string[][] {
  const first = monthStart(month);
  const nextMonth = addMonths(first, 1);
  const weeks: string[][] = [];
  let cursor = weekStartOf(first, weekStart);
  while (cursor < nextMonth) {
    const week = Array.from({ length: 7 }, (_, index) => addDays(cursor, index));
    weeks.push(week);
    cursor = addDays(cursor, 7);
  }
  return weeks;
}

/** `day` dentro de `[min, max]`; un extremo vacío no pone límite. */
export function clampDay(day: string, min?: string, max?: string): string {
  if (min && isDay(min) && day < min) return min;
  if (max && isDay(max) && day > max) return max;
  return day;
}

/** Si `day` está entre los dos extremos, incluidos. Un extremo vacío no pone límite. */
export function withinDays(day: string, min?: string, max?: string): boolean {
  return !((min && isDay(min) && day < min) || (max && isDay(max) && day > max));
}
