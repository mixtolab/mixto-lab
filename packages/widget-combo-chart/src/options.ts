/**
 * Las opciones del combinado, leídas en el navegador sin Zod. Las listas son las mismas que usa el
 * esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import { flag, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import { MAX_SERIES, type Marks, readMarks, readNames } from "@mixto/widgets-kit/series";

export { MAX_SERIES };

export interface ComboOptions {
  /** Las barras una encima de otra, en vez de lado a lado. */
  readonly stacked: boolean;
  /** El nombre de cada serie de barras y de líneas, en el orden de su ranura. */
  readonly barNames: readonly string[];
  readonly lineNames: readonly string[];
  readonly showLegend: boolean;
  /** La forma del eje de la izquierda (las barras) y la del de la derecha (las líneas). */
  readonly leftForm: ValueForm;
  readonly rightForm: ValueForm;
  readonly marks: Marks;
}

/** La forma de un eje, por su prefijo: `leftFormat`, `leftDecimals`, `leftAbbreviate`. */
const formAt = (options: unknown, side: "left" | "right"): ValueForm =>
  formOf({
    format: option(options, `${side}Format`),
    decimals: option(options, `${side}Decimals`),
    abbreviate: option(options, `${side}Abbreviate`),
  });

export function readOptions(options: unknown): ComboOptions {
  return {
    stacked: flag(option(options, "stacked"), false),
    barNames: readNames(options, "barNames"),
    lineNames: readNames(options, "lineNames"),
    showLegend: flag(option(options, "showLegend"), true),
    leftForm: formAt(options, "left"),
    rightForm: formAt(options, "right"),
    marks: readMarks(options),
  };
}
