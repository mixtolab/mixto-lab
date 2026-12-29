/**
 * The help a source error brings: what whoever administers the connection can do (ADR 0234). The
 * connector writes it, in each language, so it does not go through the app files. With nothing at
 * runtime from `@mixto/connectors`: it runs in the browser.
 */
import { z } from "zod";

export const sourceHelpSchema = z.object({
  text: z.record(z.string(), z.string()),
  code: z.string().optional(),
});
export type SourceHelp = z.infer<typeof sourceHelpSchema>;

/** The text in the screen language: the variant, the language without region or English. */
export function helpText(help: SourceHelp, locale: string): string {
  const own = (key: string) => (Object.hasOwn(help.text, key) ? help.text[key] : undefined);
  const [language = locale] = locale.split("-");
  return own(locale) ?? own(language) ?? own("en") ?? "";
}
