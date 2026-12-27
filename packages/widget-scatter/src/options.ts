/**
 * Las opciones de la dispersión, leídas en el navegador sin Zod. Las listas y los límites son los
 * mismos que usa el esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import { choice, decimalsOf, flag, option } from "@mixto/widgets-kit/choices";
import { intOf, numberOf, textOf } from "@mixto/widgets-kit/parts";

/** Dónde va la línea que parte un eje en dos: de ahí salen los cuadrantes. */
export const LINES = ["average", "median", "value", "none"] as const;
export type Line = (typeof LINES)[number];

/** Los cuatro cuadrantes, por su esquina. */
export const QUADRANTS = ["topRight", "topLeft", "bottomLeft", "bottomRight"] as const;
export type Quadrant = (typeof QUADRANTS)[number];

export const QUADRANT_NAME_MAX = 30;
/** Cuántos puntos se dibujan a lo más: los que siguen no se dibujan, y se dice. */
export const MIN_POINTS = 10;
export const MAX_POINTS = 2000;
/** Cuántos grupos (colores) se dibujan a lo más; los que pasan se juntan en «Otros». */
export const MIN_GROUPS = 2;
export const MAX_GROUPS = 12;

export interface ScatterOptions {
  readonly xLine: Line;
  readonly yLine: Line;
  /** Dónde va la línea con `value`. Sin número, ese eje no tiene línea. */
  readonly xValue: number | null;
  readonly yValue: number | null;
  /** El nombre de cada cuadrante; `null`: sin nombre. */
  readonly topRight: string | null;
  readonly topLeft: string | null;
  readonly bottomLeft: string | null;
  readonly bottomRight: string | null;
  /** Debajo del dibujo, cuántos puntos caen en cada cuadrante. */
  readonly showCounts: boolean;
  readonly showLegend: boolean;
  readonly xDecimals: number | null;
  readonly yDecimals: number | null;
  readonly maxPoints: number;
  readonly maxGroups: number;
}

export const DEFAULT_OPTIONS: ScatterOptions = {
  xLine: "average",
  yLine: "average",
  xValue: null,
  yValue: null,
  topRight: null,
  topLeft: null,
  bottomLeft: null,
  bottomRight: null,
  showCounts: true,
  showLegend: true,
  xDecimals: null,
  yDecimals: null,
  maxPoints: 500,
  // La paleta del tema tiene seis colores: con más grupos se repiten.
  maxGroups: 6,
};

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): ScatterOptions {
  const name = (key: Quadrant) => textOf(option(options, key), QUADRANT_NAME_MAX);
  return {
    xLine: choice(LINES, option(options, "xLine"), DEFAULT_OPTIONS.xLine),
    yLine: choice(LINES, option(options, "yLine"), DEFAULT_OPTIONS.yLine),
    xValue: numberOf(option(options, "xValue")),
    yValue: numberOf(option(options, "yValue")),
    topRight: name("topRight"),
    topLeft: name("topLeft"),
    bottomLeft: name("bottomLeft"),
    bottomRight: name("bottomRight"),
    showCounts: flag(option(options, "showCounts"), DEFAULT_OPTIONS.showCounts),
    showLegend: flag(option(options, "showLegend"), DEFAULT_OPTIONS.showLegend),
    xDecimals: decimalsOf(option(options, "xDecimals")),
    yDecimals: decimalsOf(option(options, "yDecimals")),
    maxPoints: intOf(
      option(options, "maxPoints"),
      MIN_POINTS,
      MAX_POINTS,
      DEFAULT_OPTIONS.maxPoints,
    ),
    maxGroups: intOf(
      option(options, "maxGroups"),
      MIN_GROUPS,
      MAX_GROUPS,
      DEFAULT_OPTIONS.maxGroups,
    ),
  };
}
