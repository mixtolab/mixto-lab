/**
 * Idiomas de la interfaz. Elegir el idioma es una regla pura para poder probarla sin servidor.
 *
 * El orden de preferencia es: lo que la persona eligió (su cuenta o, sin sesión, la cookie de
 * este navegador), el idioma del espacio de trabajo, lo que pide el navegador y, al final, el
 * primero de la lista.
 */
export const LOCALES = ["es", "en"] as const;
export type Locale = (typeof LOCALES)[number];

/** Cookie que guarda el idioma elegido en este navegador. */
export const LOCALE_COOKIE = "mixto-locale";

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** Lleva una etiqueta como `es-CL` o `EN_us` al idioma de la interfaz que le corresponde. */
export function toLocale(tag: string | null | undefined): Locale | null {
  if (!tag) return null;
  const language = tag.trim().toLowerCase().split(/[-_]/)[0];
  return isLocale(language) ? language : null;
}

/** Idiomas de una cabecera Accept-Language, en el orden de preferencia que declara. */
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
  /** Idioma guardado en la cuenta de la persona. */
  user?: string | null | undefined;
  /** Idioma elegido en este navegador. */
  cookie?: string | null | undefined;
  /** Idioma del espacio de trabajo. */
  workspace?: string | null | undefined;
  /** Cabecera Accept-Language del navegador. */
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
