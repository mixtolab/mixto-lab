/**
 * Dónde cae cada punto de una serie de tiempo, para emparejarlo con el período con que se compara
 * (ADR 0162). Se compara el reloj de la zona del espacio, no cuántas horas pasaron: las 09:00 de
 * un día contra las 09:00 del otro, aunque entre medio haya cambiado la hora.
 *
 * - Una fecha (`AAAA-MM-DD`) es ella misma.
 * - Un `datetime` sin zona es una hora de reloj y se lee tal cual.
 * - Un instante (con `Z`) se lee en la zona del espacio, que llega de quien llama.
 *
 * La hora que se repite al atrasar el reloj son dos puntos: la primera vuelta se compara con la
 * primera y la segunda con la segunda. La hora que no existe al adelantarlo no tiene pareja.
 */
import { type ZoneClock, zoneClock } from "@mixto/core";
import { isCalendarDate } from "./dates";

export interface TimePoint {
  readonly date: string;
  /** La hora del reloj, sin ceros de más en la fracción; vacía en una fecha sola. */
  readonly time: string;
  /** 0 la primera vez que el reloj marca esa hora ese día; 1 la segunda. */
  readonly turn: 0 | 1;
  /** Es el primer instante de su día (la medianoche, o la 01:00 si ese día la medianoche no existe). */
  readonly dayStart: boolean;
}

const DATETIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z)?$/;

/**
 * Lee puntos de tiempo en una zona. Armar el lector de la zona es lo caro: se arma una vez, y solo
 * si llega un instante. Devuelve `null` si el texto no es una fecha ni un `datetime`.
 *
 * La zona la lee el lector de `@mixto/core` (ADR 0187), en su forma para series: una serie larga
 * pide miles de instantes, y el adelanto se pregunta a `Intl` en los bordes de cada hora y no por
 * cada instante. Un instante fuera de los años 0001 a 9999 en la zona es `date_out_of_range`; los
 * de los bordes de esos años se leen, aunque el día antes o el después ya no tengan fecha.
 */
export function timeReader(timezone: string): (value: string) => TimePoint | null {
  let clock: ZoneClock | undefined;
  return (value) => {
    if (isCalendarDate(value)) return { date: value, time: "", turn: 0, dayStart: true };
    const match = DATETIME.exec(value);
    if (!match) return null;
    const [, date = "", text = "", digits = "", zulu] = match;
    if (!isCalendarDate(date)) return null;
    const fraction = digits.replace(/0+$/, "");
    const time = (clockText: string) => (fraction === "" ? clockText : `${clockText}.${fraction}`);
    if (zulu === undefined) {
      const dayStart = text === "00:00:00" && fraction === "";
      return { date, time: time(text), turn: 0, dayStart };
    }
    const epoch = Date.parse(`${date}T${text}Z`);
    if (Number.isNaN(epoch)) return null;
    clock ??= zoneClock(timezone, { series: true });
    const here = clock.point(epoch);
    return {
      date: here.date,
      time: time(here.time),
      turn: here.turn,
      dayStart: fraction === "" && here.dayStart,
    };
  };
}

/**
 * La llave con que se emparejan dos puntos. Con `byDay` solo cuenta la fecha: es para una serie
 * donde todos los puntos, de los dos lados, son el primer instante de su día.
 */
export function timeKey(point: TimePoint, date: string, byDay: boolean): string {
  return byDay ? date : `${date} ${point.time} ${point.turn}`;
}
