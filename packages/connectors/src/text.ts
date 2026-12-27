/**
 * Textos del conector que ve una persona: su nombre, las etiquetas de sus campos, las ayudas.
 *
 * Un conector trae sus propios textos en el manifiesto, en todos los idiomas del producto. Así
 * sumar un conector no toca los archivos de idioma de la app: todo lo suyo vive en su carpeta.
 */
import { z } from "zod";

/** Idiomas que todo texto de un conector debe traer. */
export const REQUIRED_LOCALES = ["en", "es"] as const;
export type RequiredLocale = (typeof REQUIRED_LOCALES)[number];

/** Un texto en cada idioma. Puede traer más idiomas que los obligatorios. */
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
 * El texto en el idioma pedido. Si el conector no trae esa variante (`es-419`), sale el idioma
 * sin región (`es`); si tampoco, en inglés.
 */
export function localize(text: LocalizedText, locale: string): string {
  const own = (key: string) => (Object.hasOwn(text, key) ? text[key] : undefined);
  const [language = locale] = locale.split("-");
  return own(locale) ?? own(language) ?? text.en;
}

/**
 * Dice si un texto trae caracteres de control: los de siempre (del 0 al 31 y el 127), los del
 * segundo bloque (128 a 159) y los separadores de línea y de párrafo. Con `allowLineBreaks`
 * se aceptan el salto de línea, el retorno de carro y la tabulación.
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
