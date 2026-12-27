/**
 * Las opciones de las barras, leídas en el navegador sin Zod. Las listas son las mismas que usa el
 * esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import { flag, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";
import { MAX_SERIES, type Marks, readMarks, readNames } from "@mixto/widgets-kit/series";

export { MAX_SERIES };

export interface BarOptions {
  /** Las series una encima de otra, en vez de lado a lado. */
  readonly stacked: boolean;
  /** Las barras de lado: las categorías de arriba abajo (un ranking). */
  readonly horizontal: boolean;
  /** El nombre de cada serie, en el orden de `values`. Vacío: el de su columna. */
  readonly names: readonly string[];
  readonly showLegend: boolean;
  readonly form: ValueForm;
  readonly marks: Marks;
}

export function readOptions(options: unknown): BarOptions {
  return {
    stacked: flag(option(options, "stacked"), false),
    horizontal: flag(option(options, "horizontal"), false),
    names: readNames(options, "names"),
    showLegend: flag(option(options, "showLegend"), true),
    form: formOf(options),
    marks: readMarks(options),
  };
}
