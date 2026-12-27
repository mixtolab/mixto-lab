/**
 * Las opciones del número destacado, leídas en el navegador sin Zod. Las listas son las mismas que
 * usa el esquema de `index.ts`; `options.test.ts` comprueba que los dos dan lo mismo.
 */
import { choice, DEFAULT_FORM, formOf, option, type ValueForm } from "@mixto/widgets-kit/choices";

/** Dónde va el bloque: pegado al comienzo (a la izquierda en es y en) o al centro de la celda. */
export const ALIGNS = ["start", "center"] as const;
export type Align = (typeof ALIGNS)[number];

/** El largo máximo del texto: un párrafo corto, lo que se lee de un vistazo junto a la cifra. */
export const MAX_TEXT_LENGTH = 280;

export interface HighlightOptions extends ValueForm {
  /** Lo que explica la cifra, escrito por quien arma la página. Vacío: solo la cifra. */
  readonly text: string;
  readonly align: Align;
}

export const DEFAULT_OPTIONS: HighlightOptions = { ...DEFAULT_FORM, text: "", align: "start" };

/** Las opciones que el visor entrega ya validadas, con su valor de fábrica si algo faltara. */
export function readOptions(options: unknown): HighlightOptions {
  const text = option(options, "text");
  return {
    ...formOf(options),
    text: typeof text === "string" && text.length <= MAX_TEXT_LENGTH ? text : DEFAULT_OPTIONS.text,
    align: choice(ALIGNS, option(options, "align"), DEFAULT_OPTIONS.align),
  };
}
