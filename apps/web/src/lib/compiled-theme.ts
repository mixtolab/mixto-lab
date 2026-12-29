/**
 * Compile a saved theme: combine it with its factory theme and build its CSS variables, with a
 * cache per version (ADR 0141).
 *
 * The **version** of a theme is its content: the key is the SHA-256 digest of what is saved. So
 * publishing a change (through the app or directly in the database) gives another key and there is
 * nothing to invalidate, and a key can never bring an old sheet. The row is still read on each
 * request: what is saved is validating and compiling.
 */
import { createHash } from "node:crypto";
import { readStoredTheme, resolveStoredTheme, type ThemeTokens } from "@mixto/core";
import { themeCss } from "./theme-css";

export interface CompiledTheme {
  tokens: ThemeTokens;
  css: string;
  /** The saved tokens that could not be read (see `readStoredTheme`). */
  ignored: readonly string[];
}

export interface Compiler {
  /** `onUnreadable` is called once per version that was not read whole, on compiling it. */
  compile(
    stored: unknown,
    onUnreadable?: (ignored: string[], error: unknown) => void,
  ): CompiledTheme;
  size(): number;
}

/**
 * On reaching the cap the version that has gone longest without being asked for leaves, and is
 * compiled again.
 */
export const THEME_CACHE_LIMIT = 100;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** The version of a saved theme: the digest of its content. */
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
        // A `Map` remembers insertion order: putting it back leaves it as the most recent.
        cache.delete(key);
        cache.set(key, hit);
        return hit;
      }
      const read = readStoredTheme(stored);
      if (read.ignored.length > 0) onUnreadable?.(read.ignored, read.error);
      const tokens = resolveStoredTheme(read.theme);
      // All requests share this object: nobody can change it.
      const compiled = deepFreeze({ tokens, css: themeCss(tokens), ignored: read.ignored });
      cache.set(key, compiled);
      // The first key is the one that has gone longest without being asked for.
      for (const oldest of cache.keys()) {
        if (cache.size <= limit) break;
        cache.delete(oldest);
      }
      return compiled;
    },
    size: () => cache.size,
  };
}
