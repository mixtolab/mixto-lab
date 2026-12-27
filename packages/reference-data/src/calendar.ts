/**
 * El calendario comercial de la empresa inventada: semanas de lunes a domingo, trimestres de 4, 5
 * y 4 semanas, y un año que termina el domingo más cercano al fin de un mes. Algunos años tienen
 * 53 semanas, y desde ahí la misma semana comercial del año anterior deja de ser la fecha de 364
 * días antes. También los feriados (fijos y móviles) y los eventos de alta venta, con nombres
 * inventados.
 */
import { civilDate, dayNumber, lastDayOfMonth, nthWeekday, weekday } from "./time";

const SUNDAY = 6;
const FRIDAY = 4;
const MONDAY = 0;

/** El domingo más cercano al último día del mes `endMonth` del año `year`. */
function fiscalEnd(year: number, endMonth: number): number {
  const last = lastDayOfMonth(year, endMonth);
  const behind = (weekday(last) - SUNDAY + 7) % 7;
  return behind <= 3 ? last - behind : last + (7 - behind);
}

export interface FiscalDay {
  /** El año comercial lleva el número del año civil en que termina. */
  readonly year: number;
  readonly period: number;
  readonly week: number;
  readonly weeksInYear: number;
  /** El mismo día de la misma semana comercial del año anterior; `null` en la semana 53. */
  readonly sameWeekLastYear: number | null;
}

/** Semanas de cada período: trimestres de 4, 5 y 4. */
const PERIOD_WEEKS = [4, 5, 4, 4, 5, 4, 4, 5, 4, 4, 5, 4] as const;

export function fiscalDay(day: number, endMonth: number): FiscalDay {
  let year = civilDate(day).year;
  while (day > fiscalEnd(year, endMonth)) year += 1;
  while (day <= fiscalEnd(year - 1, endMonth)) year -= 1;
  const start = fiscalEnd(year - 1, endMonth) + 1;
  const weeksInYear = (fiscalEnd(year, endMonth) - start + 1) / 7;
  const week = Math.floor((day - start) / 7) + 1;
  let period = 1;
  let covered = 0;
  for (const [index, weeks] of PERIOD_WEEKS.entries()) {
    period = index + 1;
    covered += weeks;
    if (week <= covered) break;
  }
  const previousStart = fiscalEnd(year - 2, endMonth) + 1;
  const previousWeeks = (start - previousStart) / 7;
  const sameWeekLastYear = week <= previousWeeks ? previousStart + (day - start) : null;
  return { year, period, week, weeksInYear, sameWeekLastYear };
}

/**
 * El mes en que termina el año comercial: el primero con un año de 53 semanas entero dentro de la
 * historia. Así la historia siempre trae el caso, parta cuando parta. Entre los doce meses hay uno
 * en cualquier ventana de cuatro años; con una más corta puede no haber, y queda diciembre.
 */
export function chooseFiscalEndMonth(from: number, to: number): number {
  const firstYear = civilDate(from).year;
  const lastYear = civilDate(to).year + 1;
  for (let endMonth = 1; endMonth <= 12; endMonth += 1) {
    for (let year = firstYear; year <= lastYear; year += 1) {
      const start = fiscalEnd(year - 1, endMonth) + 1;
      const end = fiscalEnd(year, endMonth);
      if (end - start + 1 === 371 && start >= from && end <= to) return endMonth;
    }
  }
  return 12;
}

/** El domingo de Pascua (algoritmo gregoriano de Meeus, solo con enteros). */
export function easterSunday(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const dayOfMonth = ((h + l - 7 * m + 114) % 31) + 1;
  return dayNumber(year, month, dayOfMonth);
}

export interface Holiday {
  readonly name: string;
  /** Si las tiendas físicas no abren ese día. */
  readonly storesClosed: boolean;
  readonly day: number;
}

export function holidaysOf(year: number): readonly Holiday[] {
  const easter = easterSunday(year);
  return [
    { name: "Año Nuevo", storesClosed: true, day: dayNumber(year, 1, 1) },
    { name: "Viernes de Pascua", storesClosed: false, day: easter - 2 },
    { name: "Lunes de Pascua", storesClosed: false, day: easter + 1 },
    { name: "Fiesta de la Siembra", storesClosed: false, day: nthWeekday(year, 5, MONDAY, 2) },
    { name: "Día de los Oficios", storesClosed: true, day: dayNumber(year, 5, 1) },
    { name: "Fiesta de la Cosecha", storesClosed: false, day: nthWeekday(year, 10, MONDAY, -1) },
    { name: "Fin de año", storesClosed: true, day: dayNumber(year, 12, 25) },
  ];
}

export interface SalesEvent {
  readonly name: string;
  /** Cuánto sube la venta, en por ciento de un día normal. */
  readonly demandPercent: number;
  readonly onlyOnline: boolean;
  readonly from: number;
  readonly to: number;
}

export function eventsOf(year: number): readonly SalesEvent[] {
  const violet = nthWeekday(year, 11, FRIDAY, -1);
  const online = nthWeekday(year, 6, MONDAY, 1);
  const midyear = nthWeekday(year, 7, FRIDAY, 2);
  const gifts = nthWeekday(year, 5, SUNDAY, 2);
  return [
    { name: "Semana Violeta", demandPercent: 320, onlyOnline: false, from: violet, to: violet + 3 },
    { name: "Noches en línea", demandPercent: 400, onlyOnline: true, from: online, to: online + 2 },
    {
      name: "Liquidación de medio año",
      demandPercent: 200,
      onlyOnline: false,
      from: midyear,
      to: midyear + 9,
    },
    { name: "Regalos de otoño", demandPercent: 180, onlyOnline: false, from: gifts - 6, to: gifts },
  ];
}

export function holidayOn(day: number): Holiday | undefined {
  return holidaysOf(civilDate(day).year).find((holiday) => holiday.day === day);
}

export function eventsOn(day: number): readonly SalesEvent[] {
  return eventsOf(civilDate(day).year).filter((event) => day >= event.from && day <= event.to);
}
