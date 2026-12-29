/**
 * Las opciones de la línea, leídas en el navegador sin Zod. Las listas son las mismas que usa el
 * esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import { choice, flag, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import {
  MAX_SERIES,
  type Marks,
  readMarks,
  readNames,
  SERIES_TONES,
  type SeriesTone,
} from "@mixto/widgets-kit/series";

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
  /** How each series is told apart, in the order of the values; `undefined`, its color. */
  readonly styles: readonly (SeriesTone | undefined)[];
  /** Write each line's last value at its end. */
  readonly endValues: boolean;
  readonly fromZero: boolean;
}

function readStyles(options: unknown): (SeriesTone | undefined)[] {
  const given = option(options, "styles");
  if (!Array.isArray(given)) return [];
  return given.slice(0, MAX_SERIES).map((one) => {
    const tone = choice(SERIES_TONES, one, "solid");
    return tone === "solid" ? undefined : tone;
  });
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
    styles: readStyles(options),
    endValues: flag(option(options, "endValues"), true),
    fromZero: flag(option(options, "fromZero"), false),
  };
}
