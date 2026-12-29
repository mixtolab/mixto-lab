/**
 * Connector texts a person sees: its name, the labels of its fields, the help texts.
 *
 * A connector brings its own texts in the manifest, in all the product's languages. That way adding
 * a connector does not touch the app's language files: everything of its own lives in its folder.
 */
import { z } from "zod";

/** Languages every text of a connector must bring. */
export const REQUIRED_LOCALES = ["en", "es"] as const;
export type RequiredLocale = (typeof REQUIRED_LOCALES)[number];

/** A text in each language. It may bring more languages than the mandatory ones. */
export type LocalizedText = {
  readonly en: string;
  readonly es: string;
  readonly [locale: string]: string;
};

export const MAX_TEXT_LENGTH = 500;

const LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

export const localizedTextSchema = z
  .record(z.string().regex(LOCALE), z.string().min(1).max(MAX_TEXT_LENGTH))
  .refine((text) => REQUIRED_LOCALES.every((locale) => Object.hasOwn(text, locale)), {
    error: `must include a text for each of: ${REQUIRED_LOCALES.join(", ")}`,
  });

/**
 * The text in the requested language. If the connector does not bring that variant (`es-419`), the
 * language without region (`es`) comes out; if not either, in English.
 */
export function localize(text: LocalizedText, locale: string): string {
  const own = (key: string) => (Object.hasOwn(text, key) ? text[key] : undefined);
  const [language = locale] = locale.split("-");
  return own(locale) ?? own(language) ?? text.en;
}

/**
 * Says whether a text brings control characters: the usual ones (0 to 31 and 127), those of the
 * second block (128 to 159) and the line and paragraph separators. With `allowLineBreaks` the line
 * break, carriage return and tab are accepted.
 */
export function hasControlCharacters(text: string, allowLineBreaks = false): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (allowLineBreaks && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}
