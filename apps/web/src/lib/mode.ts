/**
 * El modo de color. Va aparte de `theme-css.ts`, que importa `@mixto/core` y con él Zod: lo que
 * el navegador usa del modo no puede traer eso al armazón (ADR 0166, el peso del visor).
 */

/** Modo de color que elige la persona. `system` sigue la preferencia del sistema operativo. */
export const MODES = ["light", "dark", "system"] as const;
export type Mode = (typeof MODES)[number];
export const MODE_COOKIE = "mixto-mode";

export function isMode(value: unknown): value is Mode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}
