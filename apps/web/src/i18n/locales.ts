/**
 * Interface languages. Choosing the language is a pure rule so it can be tested without a server.
 *
 * The order of preference is: what the person chose (their account or, without a session, the
 * cookie of this browser), the workspace language, what the browser asks and, at the end, the first
 * of the list.
 */
export const LOCALES = ["es", "en"] as const;
export type Locale = (typeof LOCALES)[number];

/** Cookie that keeps the language chosen in this browser. */
export const LOCALE_COOKIE = "mixto-locale";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** Takes a tag like `es-CL` or `EN_us` to the interface language that corresponds to it. */
export function toLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  const language = tag.trim().toLowerCase().split(/[-_]/)[0];
  return isLocale(language) ? language : null;
}

/** Languages of an Accept-Language header, in the order of preference it declares. */
export function fromAcceptLanguage(header: string | null | undefined): Locale[] {
  if (!header) return [];
  return header
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q ? Number(q.slice(2)) : 1;
      return { locale: toLocale(tag), weight: Number.isFinite(weight) ? weight : 0, index };
    })
    .filter((x): x is { locale: Locale; weight: number; index: number } => x.locale !== null)
    .filter((x) => x.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .map((x) => x.locale);
}

export interface LocaleSources {
  /** Language saved in the person's account. */
  user?: string | null | undefined;
  /** Language chosen in this browser. */
  cookie?: string | null | undefined;
  /** Workspace language. */
  workspace?: string | null | undefined;
  /** Accept-Language header of the browser. */
  acceptLanguage?: string | null | undefined;
}

export function pickLocale(sources: LocaleSources): Locale {
  return (
    toLocale(sources.user) ??
    toLocale(sources.cookie) ??
    toLocale(sources.workspace) ??
    fromAcceptLanguage(sources.acceptLanguage)[0] ??
    LOCALES[0]
  );
}
