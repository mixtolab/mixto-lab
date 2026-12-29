/**
 * What the discovery tools share (ADR 0268): their caps, the text search of the lists and how what
 * does not exist is answered. A tool does not import another, so what is common lives here.
 */
import { isAppError } from "@mixto/core";
import { type ToolLimits, toolError } from "@mixto/tools";
import { z } from "zod";

/** How many elements a list brings per call. With more, it is narrowed with `search`. */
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

/** Without capitals or accents: «región» is found by typing «REGION». */
const folded = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase();

/** Says whether any of some texts carries `search`. Without `search`, all match. */
export function matcher(search: string | undefined) {
  const wanted = search === undefined ? null : folded(search);
  return (texts: readonly (string | null)[]): boolean =>
    wanted === null || texts.some((text) => text !== null && folded(text).includes(wanted));
}

/**
 * What a service does not find, said so that the agent knows what to do. The service answers the
 * same whether it does not exist, the person cannot see it or it is from another workspace.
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
