/**
 * That of the app screens: the screen language, with the workspace region when it is of that same
 * language. That way a sentence and the date it carries do not come out in different languages. The
 * words of the dates of a page go in it too (ADR 0372). It goes apart from `format.ts`, which brings
 * the format function: the shell uses it in the initial load of every screen (ADR 0166).
 */
export function screenLocale(uiLocale: string, formatLocale: string | null): string {
  if (formatLocale === null) return uiLocale;
  return new Intl.Locale(formatLocale).language === uiLocale ? formatLocale : uiLocale;
}
