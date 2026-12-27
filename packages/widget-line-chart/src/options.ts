/**
 * Las opciones de la línea, leídas en el navegador sin Zod. Las listas son las mismas que usa el
 * esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import { choice, flag, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import { MAX_SERIES, type Marks, readMarks, readNames } from "@mixto/widgets-kit/series";

export { MAX_SERIES };

/** Sin relleno, rellenas cada una hasta el cero, o apiladas: cada una sobre la anterior. */
export const AREAS = ["none", "filled", "stacked"] as const;
export type Area = (typeof AREAS)[number];

export interface LineOptions {
  readonly area: Area;
  /** El nombre de cada serie, en el orden de `values`. Vacío: el de su columna. */
  readonly names: readonly string[];
  readonly showLegend: boolean;
  /** Decir con qué fechas se compara. */
  readonly showPeriods: boolean;
  /** Dibujar, detrás de cada línea, la de con qué se compara. */
  readonly showCompared: boolean;
  readonly form: ValueForm;
  readonly marks: Marks;
}

export function readOptions(options: unknown): LineOptions {
  return {
    area: choice(AREAS, option(options, "area"), "filled"),
    names: readNames(options, "names"),
    showLegend: flag(option(options, "showLegend"), true),
    showPeriods: flag(option(options, "showPeriods"), true),
    showCompared: flag(option(options, "showCompared"), true),
    form: formOf(options),
    marks: readMarks(options),
  };
}
