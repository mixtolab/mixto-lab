/**
 * Las opciones del árbol de rectángulos, leídas en el navegador sin Zod. Las listas y los límites
 * son los mismos que usa el esquema de `index.ts`; `options.test.ts` comprueba que dan lo mismo.
 */
import { choice, DEFAULT_FORM, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import { intOf } from "@mixto/widgets-kit/parts";

/** Qué dice cada rectángulo debajo de su nombre. */
export const LABELS = ["value", "share", "name"] as const;
export type Labels = (typeof LABELS)[number];

/** Cuántos rectángulos se dibujan a lo más; lo que pasa se junta en «Otros». */
export const MIN_ITEMS = 2;
export const MAX_ITEMS = 200;

export interface TreemapOptions extends ValueForm {
  readonly labels: Labels;
  readonly maxItems: number;
}

export const DEFAULT_OPTIONS: TreemapOptions = { ...DEFAULT_FORM, labels: "value", maxItems: 30 };

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): TreemapOptions {
  return {
    ...formOf(options),
    labels: choice(LABELS, option(options, "labels"), DEFAULT_OPTIONS.labels),
    maxItems: intOf(option(options, "maxItems"), MIN_ITEMS, MAX_ITEMS, DEFAULT_OPTIONS.maxItems),
  };
}
