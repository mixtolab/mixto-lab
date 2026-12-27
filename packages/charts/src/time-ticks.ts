/**
 * Dónde caen las marcas de un eje de tiempo en la zona horaria del espacio (ADR 0169): a la hora
 * redonda, la medianoche o el comienzo de semana, mes, trimestre o año **de esa zona**. Es solo
 * cuentas: no escribe texto ni conoce la librería (`time-scale.ts` se las entrega). La hora de
 * reloj y el comienzo de cada día los da el lector de zonas de `@mixto/core` (`zone-clock.ts`).
 *
 * Supone que una zona no cambia de diferencia con UTC dos veces en un mismo día. Si lo hiciera,
 * una marca de ese día podría quedar corrida o faltar. Cada marca seguiría escribiendo la hora que
 * de verdad señala, y no se toca ningún dato.
 */
import { type GRANULARITIES, type ZoneClock, zoneClock } from "@mixto/core";

export interface TickCalendar {
  /** Zona IANA. */
  readonly timeZone: string;
  /** Primer día de la semana: 1 lunes ... 7 domingo. */
  readonly weekStart: number;
}

export type TickUnit = "millisecond" | "second" | "minute" | (typeof GRANULARITIES)[number];

export interface TickStep {
  readonly unit: TickUnit;
  readonly count: number;
  /** Cuánto dura más o menos: solo sirve para elegir el paso. */
  readonly length: number;
}

/** Tope de marcas: el paso nunca es tan fino que el eje pida más (salvo unas pocas medianoches). */
export const MAX_TIME_TICKS = 1_000;

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Años 0001 a 9999, con un margen para que ninguna zona se salga. */
const EARLIEST = Date.parse("0001-01-03T00:00:00Z");
const LATEST = Date.parse("9999-12-29T00:00:00Z");

const steps = (unit: TickUnit, length: number, counts: readonly number[]): TickStep[] =>
  counts.map((count) => ({ unit, count, length: count * length }));

/** De fino a grueso. Los pasos de hora, minuto y segundo dividen al que les sigue. */
const LADDER: readonly TickStep[] = [
  ...steps("millisecond", 1, [1, 2, 5, 10, 20, 50, 100, 200, 500]),
  ...steps("second", SECOND, [1, 2, 5, 10, 15, 20, 30]),
  ...steps("minute", MINUTE, [1, 2, 5, 10, 15, 20, 30]),
  ...steps("hour", HOUR, [1, 2, 3, 4, 6, 12]),
  ...steps("day", DAY, [1, 2, 4]),
  ...steps("week", 7 * DAY, [1, 2]),
  ...steps("month", 31 * DAY, [1, 2]),
  ...steps("quarter", 92 * DAY, [1, 2]),
  ...steps("year", 366 * DAY, [1, 2, 5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000]),
];

const COARSEST = LADDER[LADDER.length - 1] as TickStep;

/** Un paso puede ser hasta un décimo más corto que lo pedido: 6 días y medio en 6 son días. */
const SLACK = 0.9;

/**
 * El paso para un tramo, dado cuánto debería haber entre dos marcas (lo calcula la librería con
 * `splitNumber`, `minInterval` y `maxInterval`).
 */
export function tickStep(span: number, wanted: number): TickStep {
  const least = Math.max(wanted, span / (MAX_TIME_TICKS * SLACK)) * SLACK;
  return LADDER.find((step) => step.length >= least) ?? COARSEST;
}

const modulo = (value: number, divisor: number) => ((value % divisor) + divisor) % divisor;

/** El día de calendario (desde el 1970-01-01) en que está la zona en un instante. */
const dayOf = (zone: ZoneClock, instant: number) => Math.floor(zone.at(instant).wall / DAY);

/** El primer día de un mes, contando los meses desde enero del año 0. */
function firstOfMonth(months: number): number {
  const date = new Date(0);
  // `setUTCFullYear` no lee un año menor a 100 como del siglo veinte.
  date.setUTCFullYear(Math.floor(months / 12), modulo(months, 12), 1);
  return date.getTime() / DAY;
}

/** Los tramos de `[from, to]` en que la diferencia con UTC no cambia. */
function stretches(zone: ZoneClock, from: number, to: number) {
  const offset = (instant: number) => zone.at(instant).offset;
  const found: Array<{ from: number; offset: number }> = [{ from, offset: offset(from) }];
  let at = from;
  let current = offset(from);
  while (at < to) {
    const next = Math.min(at + DAY, to);
    const then = offset(next);
    if (then !== current) {
      let before = at;
      let after = next;
      while (after - before > 1) {
        const middle = Math.floor((before + after) / 2);
        if (offset(middle) === current) before = middle;
        else after = middle;
      }
      found.push({ from: after, offset: then });
      current = then;
    }
    at = next;
  }
  return found;
}

/**
 * Dentro de un día. Se recorre el reloj tramo por tramo: la hora que se repite da sus dos marcas
 * y la que no existe, ninguna.
 */
function clockTicks(zone: ZoneClock, from: number, to: number, every: number): number[] {
  const parts = stretches(zone, from, to);
  const found: number[] = [];
  for (const [index, part] of parts.entries()) {
    const end = parts[index + 1]?.from ?? to + 1;
    let tick = Math.ceil((part.from + part.offset) / every) * every - part.offset;
    for (; tick < end; tick += every) found.push(tick);
  }
  return found;
}

/** De un día en adelante: la fecha de cada marca, como días desde el 1970-01-01. */
function calendarDays(step: TickStep, weekStart: number, first: number, last: number): number[] {
  const found: number[] = [];
  if (step.unit === "day" || step.unit === "week") {
    const every = step.unit === "week" ? 7 * step.count : step.count;
    // El 1970-01-01 fue jueves (4). Se cuenta siempre desde el mismo día: al acercar o correr el
    // eje, las marcas no cambian de lugar.
    const anchor = step.unit === "week" ? modulo(weekStart - 4, 7) : 0;
    let day = first - modulo(first - anchor, every);
    for (; day <= last; day += every) found.push(day);
    return found;
  }
  const months = { month: 1, quarter: 3, year: 12 }[step.unit as "month" | "quarter" | "year"];
  const every = months * step.count;
  const start = new Date(first * DAY);
  const index = start.getUTCFullYear() * 12 + start.getUTCMonth();
  for (let month = index - modulo(index, every); ; month += every) {
    const day = firstOfMonth(month);
    if (day > last) return found;
    found.push(day);
  }
}

/**
 * Las marcas de `[from, to]`, de menor a mayor y sin repetir. `wanted` es cuánto debería haber
 * entre dos. Fuera de los años que se pueden escribir no hay marcas.
 *
 * Los bordes son números reales: el eje empieza y termina donde los datos, y un instante puede
 * traer fracción de milisegundo (un dato con microsegundos, una cuenta con segundos). Una marca es
 * un milisegundo entero, así que las cuentas de reloj se hacen con el primero y el último
 * milisegundo entero del tramo: el lector de zonas solo lee milisegundos enteros.
 */
export function timeTicks(
  from: number,
  to: number,
  wanted: number,
  calendar: TickCalendar,
): { unit: TickUnit; values: number[] } {
  const step = tickStep(to - from, wanted);
  const low = Math.ceil(from);
  const high = Math.floor(to);
  if (!(low >= EARLIEST && high <= LATEST && low < high)) return { unit: step.unit, values: [] };
  const zone = zoneClock(calendar.timeZone);
  let values: number[];
  if (step.length < DAY) {
    values = clockTicks(zone, low, high, step.length);
    if (step.unit === "hour") {
      // Cada día empieza con su marca, también el que no tiene medianoche.
      for (let day = dayOf(zone, low); day <= dayOf(zone, high); day += 1) {
        values.push(zone.startOfDay(day));
      }
    }
  } else {
    // Un día de margen a cada lado. Un paso largo parte antes: esos días se descartan sin
    // preguntar por ellos, que pueden caer antes del año 1.
    const first = dayOf(zone, low) - 1;
    values = calendarDays(step, calendar.weekStart, first, dayOf(zone, high) + 1)
      .filter((day) => day >= first)
      .map((day) => zone.startOfDay(day));
  }
  // Un día que la zona se saltó entero empieza en el mismo instante que el siguiente.
  const unique = new Set(values.filter((value) => value >= low && value <= high));
  return { unit: step.unit, values: [...unique].sort((a, b) => a - b) };
}
