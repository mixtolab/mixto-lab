/**
 * Lo que comparten las herramientas de descubrir (ADR 0268): sus topes, la búsqueda por texto de
 * las listas y cómo se contesta lo que no existe. Una herramienta no importa a otra, así que lo
 * común vive aquí.
 */
import { isAppError } from "@mixto/core";
import { type ToolLimits, toolError } from "@mixto/tools";
import { z } from "zod";

/** Cuántos elementos trae una lista por llamada. Con más, se afina con `search`. */
export const LIST_ITEMS = 200;

export const READ_LIMITS: ToolLimits = {
  timeoutMs: 30_000,
  perMinute: 120,
  maxInputBytes: 2_000,
  maxReplyBytes: 200_000,
  maxItems: null,
};

export const LIST_LIMITS: ToolLimits = { ...READ_LIMITS, maxItems: LIST_ITEMS };

export const searchInput = z
  .string()
  .min(1)
  .max(100)
  .describe("Only the ones whose name or description contains this text.")
  .optional();

export const idInput = (what: string, from: string) =>
  z.string().min(1).max(100).describe(`The id of ${what}, as returned by ${from}.`);

/** Sin mayúsculas ni tildes: «región» se encuentra escribiendo «REGION». */
const folded = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase();

/** Dice si alguno de unos textos lleva `search`. Sin `search`, todos cumplen. */
export function matcher(search: string | undefined) {
  const wanted = search === undefined ? null : folded(search);
  return (texts: readonly (string | null)[]): boolean =>
    wanted === null || texts.some((text) => text !== null && folded(text).includes(wanted));
}

/**
 * Lo que un servicio no encuentra, dicho para que el agente sepa qué hacer. El servicio contesta
 * igual si no existe, si la persona no lo puede ver o si es de otro espacio.
 */
export async function found<T>(
  work: Promise<T>,
  missing: { readonly reason: string; readonly message: string; readonly hint: string },
): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!isAppError(error) || error.code !== "not_found") throw error;
    const { reason, message, hint } = missing;
    throw toolError("not_found", message, { reason, hint });
  }
}
