/**
 * Las opciones de las barras al 100 %, leídas en el navegador sin Zod. Las listas y los límites
 * son los mismos que usa el esquema de `index.ts`; `options.test.ts` comprueba que dan lo mismo.
 */
import { choice, flag, option } from "@mixto/widgets-kit/choices";
import { intOf } from "@mixto/widgets-kit/parts";

/** Hacia dónde crecen las barras. Acostadas, el nombre de cada categoría se lee entero. */
export const ORIENTATIONS = ["horizontal", "vertical"] as const;
export type Orientation = (typeof ORIENTATIONS)[number];

/** Cuántas barras y cuántas series se dibujan a lo más; lo que pasa se junta en «Otros». */
export const MIN_CATEGORIES = 2;
export const MAX_CATEGORIES = 50;
export const MIN_SERIES = 2;
export const MAX_SERIES = 12;

export interface PercentBarsOptions {
  readonly orientation: Orientation;
  readonly showLegend: boolean;
  /** El porcentaje escrito dentro de cada tramo. */
  readonly showLabels: boolean;
  readonly maxCategories: number;
  readonly maxSeries: number;
}

export const DEFAULT_OPTIONS: PercentBarsOptions = {
  orientation: "horizontal",
  showLegend: true,
  showLabels: false,
  maxCategories: 12,
  // La paleta del tema tiene seis colores: con más series se repiten.
  maxSeries: 6,
};

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): PercentBarsOptions {
  return {
    orientation: choice(ORIENTATIONS, option(options, "orientation"), DEFAULT_OPTIONS.orientation),
    showLegend: flag(option(options, "showLegend"), DEFAULT_OPTIONS.showLegend),
    showLabels: flag(option(options, "showLabels"), DEFAULT_OPTIONS.showLabels),
    maxCategories: intOf(
      option(options, "maxCategories"),
      MIN_CATEGORIES,
      MAX_CATEGORIES,
      DEFAULT_OPTIONS.maxCategories,
    ),
    maxSeries: intOf(
      option(options, "maxSeries"),
      MIN_SERIES,
      MAX_SERIES,
      DEFAULT_OPTIONS.maxSeries,
    ),
  };
}
