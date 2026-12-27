/// <reference path="./lang.d.ts" />
/**
 * Las marcas de un eje de tiempo las calcula la capa en la zona del espacio (`time-ticks.ts`). La
 * librería las elige con la zona del equipo que dibuja, y su manera pública de fijarlas
 * (`axisLabel.customValues` y `axisTick.customValues`) es una lista quieta: al acercar con el zoom
 * o al esconder una serie desde la leyenda, el eje cambia de tramo y las de afuera se descartan,
 * así que puede quedar sin ninguna. Por eso se responde donde la librería las pide
 * (`getTicks` de su escala de tiempo), con el tramo que el eje tiene en ese momento (ADR 0169).
 *
 * El calendario viaja con cada gráfico en `useUTC`, la única clave de la opción que la librería le
 * entrega a la escala tal como viene. La capa no deja que una opción la escriba.
 *
 * Toca una pieza interna de la versión exacta que fija `package.json` (6.1.0). Si otra versión la
 * cambia, `time-ticks.test.ts` da rojo, o este archivo no encuentra el método y falla al cargar. No
 * hay datos en juego.
 */
import TimeScale from "echarts/lib/scale/Time.js";
import { type TickCalendar, type TickUnit, timeTicks } from "./time-ticks";

/** La clave con que el calendario va dentro de `useUTC`. */
const CALENDAR = "mxCalendar";

/** El valor de `useUTC` con que un gráfico pide sus marcas en una zona. */
export function calendarOption(calendar: TickCalendar) {
  return { [CALENDAR]: calendar };
}

function calendarOf(value: unknown): TickCalendar | undefined {
  return value !== null && typeof value === "object"
    ? (value as { [CALENDAR]?: TickCalendar })[CALENDAR]
    : undefined;
}

/** La librería rotula con sus propias unidades: una semana es un día, y un trimestre, un mes. */
const LIBRARY_UNIT = {
  millisecond: "millisecond",
  second: "second",
  minute: "minute",
  hour: "hour",
  day: "day",
  week: "day",
  month: "month",
  quarter: "month",
  year: "year",
} as const satisfies Record<TickUnit, string>;

const prototype = TimeScale.prototype;
const original = prototype.getTicks;
if (typeof original !== "function") {
  throw new Error("charts: the time scale of this library version has no getTicks");
}

prototype.getTicks = function (options) {
  const calendar = calendarOf(this._useUTC);
  // Sin zona (el navegador no conoce la del espacio) no hay marcas que calcular: cada rótulo dice
  // que no hay zona. Y sin intervalo la librería todavía no armó el eje.
  if (!calendar || !this._interval) return original.call(this, options);
  const [from, to] = this.getExtent();
  const { unit, values } = timeTicks(from, to, this._approxInterval, calendar);
  const time = { level: 0, upperTimeUnit: LIBRARY_UNIT[unit], lowerTimeUnit: LIBRARY_UNIT[unit] };
  const ticks: ReturnType<typeof original> = values.map((value) => ({ value, time }));
  // Como la librería: los bordes del eje van también, marcados para que su rótulo se esconda.
  if (values[0] !== from) ticks.unshift({ value: from, time, notNice: true });
  if (values[values.length - 1] !== to) ticks.push({ value: to, time, notNice: true });
  return ticks;
};
