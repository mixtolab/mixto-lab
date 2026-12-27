/**
 * Un eje de tiempo solo recibe instantes que no se puedan leer de dos maneras (ADR 0164). La
 * librería lee un texto sin zona (`2026-03-05`) en la hora local del navegador y, con una
 * diferencia como `+05:30`, se come los minutos (`parseDate`): formateado en la zona del espacio,
 * el día o la hora saldrían corridos, y distinto en cada máquina. Valen un número (milisegundos),
 * un `Date` y un texto ISO terminado en `Z`. Una fecha sin hora va en un eje de categoría con la
 * forma `date`, que se escribe como viene. Y la forma de un eje de tiempo lleva la hora: un eje
 * señala instantes (el puntero, los bordes y las marcas finas del zoom), y una forma de solo fecha
 * diría lo mismo de dos horas distintas. Dónde caen las marcas lo calcula la capa en la zona del
 * espacio (ADR 0169), así que una opción no las fija.
 */
import { type ChartOption, ChartOptionError } from "./option";

const INSTANT_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/;
/** Lo que la librería entiende como «sin dato» o como el borde de los datos. */
const NOT_A_TIME = new Set(["-", "", "dataMin", "dataMax"]);

type Dict = Record<string, unknown>;

function isDict(value: unknown): value is Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value];

function checkInstant(value: unknown, path: string): void {
  if (value === null || value === undefined) return;
  if (typeof value === "number" || value instanceof Date) return;
  if (typeof value === "string" && (INSTANT_TEXT.test(value) || NOT_A_TIME.has(value))) return;
  throw new ChartOptionError(
    path,
    "a time axis takes milliseconds, a Date or an ISO instant ending in Z",
  );
}

/** Lanza `ChartOptionError` si algo de un eje de tiempo se podría leer corrido. */
export function checkTimeAxes(option: ChartOption): void {
  const times = new Set<string>();
  for (const dim of ["xAxis", "yAxis"] as const) {
    for (const [index, raw] of listOf(option[dim]).entries()) {
      if (!isDict(raw) || raw.type !== "time") continue;
      times.add(`${dim}${index}`);
      const path = Array.isArray(option[dim]) ? `${dim}[${index}]` : dim;
      const shape = raw.valueFormat as Dict | undefined;
      if (shape !== undefined && shape.kind !== "datetime") {
        throw new ChartOptionError(`${path}.valueFormat.kind`, "a time axis shows date and time");
      }
      for (const piece of ["axisLabel", "axisTick"] as const) {
        if (isDict(raw[piece]) && raw[piece].customValues !== undefined) {
          throw new ChartOptionError(
            `${path}.${piece}.customValues`,
            "the layer places the ticks of a time axis",
          );
        }
      }
      checkInstant(raw.min, `${path}.min`);
      checkInstant(raw.max, `${path}.max`);
      const pointer = isDict(raw.axisPointer) ? raw.axisPointer.value : undefined;
      checkInstant(pointer, `${path}.axisPointer.value`);
    }
  }
  if (times.size === 0) return;
  if (option.dataset !== undefined) {
    throw new ChartOptionError("dataset", "a time axis takes its data in each series");
  }
  for (const [index, zoom] of listOf(option.dataZoom).entries()) {
    if (!isDict(zoom)) continue;
    checkInstant(zoom.startValue, `dataZoom[${index}].startValue`);
    checkInstant(zoom.endValue, `dataZoom[${index}].endValue`);
  }
  for (const [index, series] of option.series.entries()) {
    const raw: Dict = series;
    const dims = (["xAxis", "yAxis"] as const).flatMap((dim, position) =>
      times.has(`${dim}${(raw[`${dim}Index`] as number | undefined) ?? 0}`) ? [position] : [],
    );
    if (dims.length === 0 || series.type === "pie" || series.type === "funnel") continue;
    if (raw.encode !== undefined) {
      throw new ChartOptionError(`series[${index}].encode`, "is not supported on a time axis");
    }
    for (const [at, item] of listOf(raw.data).entries()) {
      const value = isDict(item) && !(item instanceof Date) ? item.value : item;
      if (value === null || value === undefined || value === "-") continue;
      const path = `series[${index}].data[${at}]`;
      if (!Array.isArray(value)) {
        throw new ChartOptionError(path, "a point on a time axis is a pair");
      }
      for (const position of dims) checkInstant(value[position], `${path}[${position}]`);
    }
  }
}
