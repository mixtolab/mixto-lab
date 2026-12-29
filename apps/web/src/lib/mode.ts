/**
 * The color mode. It goes apart from `theme-css.ts`, which imports `@mixto/core` and with it Zod:
 * what the browser uses of the mode cannot bring that into the shell (ADR 0166, the viewer weight).
 */

/** Color mode the person chooses. `system` follows the operating system preference. */
export const MODES = ["light", "dark", "system"] as const;
export type Mode = (typeof MODES)[number];
export const MODE_COOKIE = "mixto-mode";

export function isMode(value: unknown): value is Mode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}
