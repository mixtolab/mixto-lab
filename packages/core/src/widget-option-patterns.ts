/**
 * Los patrones que el esquema de opciones de un tipo de widget puede usar (ADR 0157, «Cambios
 * después de la revisión»). Es una lista cerrada: un `regex` con otro patrón no pasa el contrato
 * (`options_not_plain`, `detail: "pattern"`), porque una expresión regular del autor puede tardar
 * horas con un texto de 30 caracteres, y no hay forma de saber cuál sin probarla.
 *
 * Sale de lo que pide el catálogo de F2. Cada patrón está medido con textos de 20.000 caracteres.
 * Sumar uno después no invalida ninguna copia congelada; quitarlo sí, así que se suma con cuidado:
 * con su caso, su medida y su razón en el ADR.
 *
 * Los formatos de Zod que el contrato acepta no van aquí ni se nombran aquí: su lista es
 * `WIDGET_OPTION_FORMATS`, en `@mixto/widgets`. Los genera la librería, y el contrato los compara
 * con los que ella misma arma.
 */
import { PAGE_NAME_PATTERN } from "./page-document";

export const WIDGET_OPTION_PATTERNS: Readonly<Record<string, RegExp>> = Object.freeze({
  /** Un nombre local (`PAGE_NAME_PATTERN`): el `id` de una pestaña, de una sección o de un panel. */
  name: PAGE_NAME_PATTERN,
});
