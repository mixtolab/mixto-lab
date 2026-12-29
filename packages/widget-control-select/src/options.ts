/**
 * Las opciones del selector, leídas en el navegador sin Zod. Las listas son las mismas que usa el
 * esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import { choice, flag, option } from "@mixto/widgets-kit/choices";

/** Los tipos de variable que escribe: una sola opción, o varias con `list`. */
export const WRITES = ["choice", "text", "number", "list", "field"] as const;

/** Cuándo se muestra la búsqueda. `auto`: desde `SEARCH_FROM` opciones. */
export const SEARCH = ["auto", "always", "never"] as const;
export type Search = (typeof SEARCH)[number];

/** Desde cuántas opciones aparece la búsqueda con `auto`: con menos, se ven todas de una mirada. */
export const SEARCH_FROM = 8;

/** Lo más largo que puede ser el texto de «nada elegido». */
export const MAX_ALL_LABEL = 60;

export interface SelectOptions {
  readonly search: Search;
  /** Mostrar la etiqueta de la variable arriba (si no, queda para el lector de pantalla). */
  readonly showLabel: boolean;
  /** En un selector simple, ofrecer «Todas» (nada elegido: el filtro no se aplica). */
  readonly allowAll: boolean;
  /**
   * Cómo se dice «nada elegido», con las palabras y el género de lo que filtra («Todos» los
   * canales). Vacío: el texto de la app.
   */
  readonly allLabel: string;
}

export const DEFAULT_OPTIONS: SelectOptions = {
  search: "auto",
  showLabel: true,
  allowAll: true,
  allLabel: "",
};

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): SelectOptions {
  const allLabel = option(options, "allLabel");
  return {
    search: choice(SEARCH, option(options, "search"), DEFAULT_OPTIONS.search),
    showLabel: flag(option(options, "showLabel"), DEFAULT_OPTIONS.showLabel),
    allowAll: flag(option(options, "allowAll"), DEFAULT_OPTIONS.allowAll),
    allLabel:
      typeof allLabel === "string" && allLabel.length <= MAX_ALL_LABEL
        ? allLabel
        : DEFAULT_OPTIONS.allLabel,
  };
}
