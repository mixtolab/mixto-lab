/**
 * Compilar un tema guardado: combinarlo con su tema de fábrica y armar sus variables CSS, con caché
 * por versión (ADR 0141).
 *
 * La **versión** de un tema es su contenido: la clave es el resumen SHA-256 de lo guardado. Así
 * publicar un cambio (por la app o directo en la base) da otra clave y no hay nada que invalidar,
 * y una clave nunca puede traer una hoja vieja. La fila se sigue leyendo en cada petición: lo que
 * se ahorra es validar y compilar.
 */
import { createHash } from "node:crypto";
import { readStoredTheme, resolveStoredTheme, type ThemeTokens } from "@mixto/core";
import { themeCss } from "./theme-css";

export interface CompiledTheme {
  tokens: ThemeTokens;
  css: string;
  /** Los tokens guardados que no se pudieron leer (ver `readStoredTheme`). */
  ignored: readonly string[];
}

export interface Compiler {
  /** `onUnreadable` se llama una vez por versión que no se leyó entera, al compilarla. */
  compile(
    stored: unknown,
    onUnreadable?: (ignored: string[], error: unknown) => void,
  ): CompiledTheme;
  size(): number;
}

/** Al llegar al tope sale la versión que lleva más tiempo sin pedirse, y se vuelve a compilar. */
export const THEME_CACHE_LIMIT = 100;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** La versión de un tema guardado: el resumen de su contenido. */
export function themeVersion(stored: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(stored) ?? "")
    .digest("hex");
}

export function createThemeCompiler(limit = THEME_CACHE_LIMIT): Compiler {
  const cache = new Map<string, CompiledTheme>();
  return {
    compile(stored, onUnreadable) {
      const key = themeVersion(stored);
      const hit = cache.get(key);
      if (hit) {
        // Un `Map` recuerda el orden de entrada: volver a ponerla la deja como la más reciente.
        cache.delete(key);
        cache.set(key, hit);
        return hit;
      }
      const read = readStoredTheme(stored);
      if (read.ignored.length > 0) onUnreadable?.(read.ignored, read.error);
      const tokens = resolveStoredTheme(read.theme);
      // Todas las peticiones comparten este objeto: nadie lo puede cambiar.
      const compiled = deepFreeze({ tokens, css: themeCss(tokens), ignored: read.ignored });
      cache.set(key, compiled);
      // La primera clave es la que lleva más tiempo sin pedirse.
      for (const oldest of cache.keys()) {
        if (cache.size <= limit) break;
        cache.delete(oldest);
      }
      return compiled;
    },
    size: () => cache.size,
  };
}
