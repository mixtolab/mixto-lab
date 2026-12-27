/**
 * Las opciones del mapa de calor, leídas en el navegador sin Zod. Las listas y los límites son los
 * mismos que usa el esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import {
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { intOf } from "@mixto/widgets-kit/parts";

/** Desde dónde empieza la escala de color: el valor más bajo, o cero. */
export const SCALE_FROM = ["min", "zero"] as const;
export type ScaleFrom = (typeof SCALE_FROM)[number];

/** Cuántas columnas y filas se dibujan a lo más: las que siguen no se dibujan, y se dice. */
export const MIN_SIDE = 2;
export const MAX_COLUMNS = 60;
export const MAX_ROWS = 40;

export interface HeatmapOptions extends ValueForm {
  /** El valor escrito dentro de cada celda. */
  readonly showValues: boolean;
  /** La escala de color, con su valor más bajo y más alto. */
  readonly showScale: boolean;
  readonly scaleFrom: ScaleFrom;
  readonly maxColumns: number;
  readonly maxRows: number;
}

export const DEFAULT_OPTIONS: HeatmapOptions = {
  ...DEFAULT_FORM,
  showValues: false,
  showScale: true,
  scaleFrom: "min",
  // Un mes de días por las horas del día cabe entero.
  maxColumns: 31,
  maxRows: 24,
};

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): HeatmapOptions {
  return {
    ...formOf(options),
    showValues: flag(option(options, "showValues"), DEFAULT_OPTIONS.showValues),
    showScale: flag(option(options, "showScale"), DEFAULT_OPTIONS.showScale),
    scaleFrom: choice(SCALE_FROM, option(options, "scaleFrom"), DEFAULT_OPTIONS.scaleFrom),
    maxColumns: intOf(
      option(options, "maxColumns"),
      MIN_SIDE,
      MAX_COLUMNS,
      DEFAULT_OPTIONS.maxColumns,
    ),
    maxRows: intOf(option(options, "maxRows"), MIN_SIDE, MAX_ROWS, DEFAULT_OPTIONS.maxRows),
  };
}
