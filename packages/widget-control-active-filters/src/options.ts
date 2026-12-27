/**
 * Las opciones de las etiquetas de filtros activos, leídas en el navegador sin Zod.
 * `options.test.ts` comprueba que dan lo mismo que el esquema de `index.ts`.
 */
import { flag, option } from "@mixto/widgets-kit/choices";

/** El evento que emite: vuelve variables al valor de la página (`clear_variables`). */
export const CLEAR_EVENT = "clear";

export interface ActiveFiltersOptions {
  /** Ofrecer «Restablecer», que vuelve todas a la vez. */
  readonly showReset: boolean;
  /** Sin filtros activos, decirlo; si no, el control queda en blanco. */
  readonly showEmpty: boolean;
}

export const DEFAULT_OPTIONS: ActiveFiltersOptions = { showReset: true, showEmpty: true };

export function readOptions(options: unknown): ActiveFiltersOptions {
  return {
    showReset: flag(option(options, "showReset"), DEFAULT_OPTIONS.showReset),
    showEmpty: flag(option(options, "showEmpty"), DEFAULT_OPTIONS.showEmpty),
  };
}
