/**
 * Las opciones de la dona, leídas en el navegador sin Zod. Las listas y los límites son los mismos
 * que usa el esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import {
  choice,
  DEFAULT_FORM,
  flag,
  formOf,
  option,
  type ValueForm,
} from "@mixto/widgets-kit/choices";
import { PALETTE_FILLS } from "@mixto/widgets-kit/legend";
import { intOf, textOf } from "@mixto/widgets-kit/parts";

/** Con hueco (dona) o entera. */
export const SHAPES = ["donut", "pie"] as const;
export type Shape = (typeof SHAPES)[number];

/** Qué acompaña al nombre de cada parte en la lista. */
export const LEGEND_VALUES = ["both", "value", "share", "none"] as const;
export type LegendValues = (typeof LEGEND_VALUES)[number];

/** Cuántas partes se dibujan a lo más; lo que pasa se junta en «Otros». */
export const MIN_SLICES = 2;
export const MAX_SLICES = 24;
export const TOTAL_LABEL_MAX = 40;

export interface DonutOptions extends ValueForm {
  readonly shape: Shape;
  /** El total, en el hueco de la dona. Sin hueco no se muestra. */
  readonly showTotal: boolean;
  /** Qué dice debajo del total; `null`: «Total», en el idioma de la pantalla. */
  readonly totalLabel: string | null;
  readonly showLegend: boolean;
  readonly legendValues: LegendValues;
  readonly maxSlices: number;
}

export const DEFAULT_OPTIONS: DonutOptions = {
  ...DEFAULT_FORM,
  shape: "donut",
  showTotal: true,
  totalLabel: null,
  showLegend: true,
  legendValues: "both",
  // Tantas partes como colores tiene la paleta del tema, con «Otros» incluida: con las opciones
  // de fábrica dos partes nunca llevan el mismo color, ni vecinas en el anillo (ADR 0193).
  maxSlices: PALETTE_FILLS.length,
};

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): DonutOptions {
  return {
    ...formOf(options),
    shape: choice(SHAPES, option(options, "shape"), DEFAULT_OPTIONS.shape),
    showTotal: flag(option(options, "showTotal"), DEFAULT_OPTIONS.showTotal),
    totalLabel: textOf(option(options, "totalLabel"), TOTAL_LABEL_MAX),
    showLegend: flag(option(options, "showLegend"), DEFAULT_OPTIONS.showLegend),
    legendValues: choice(
      LEGEND_VALUES,
      option(options, "legendValues"),
      DEFAULT_OPTIONS.legendValues,
    ),
    maxSlices: intOf(
      option(options, "maxSlices"),
      MIN_SLICES,
      MAX_SLICES,
      DEFAULT_OPTIONS.maxSlices,
    ),
  };
}
