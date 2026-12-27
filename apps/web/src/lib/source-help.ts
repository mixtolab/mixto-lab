/**
 * La ayuda que trae un error de la fuente: qué puede hacer quien administra la conexión (ADR
 * 0234). La escribe el conector, en cada idioma, así que no pasa por los archivos de la app. Sin
 * nada de tiempo de ejecución de `@mixto/connectors`: corre en el navegador.
 */
import { z } from "zod";

export const sourceHelpSchema = z.object({
  text: z.record(z.string(), z.string()),
  code: z.string().optional(),
});
export type SourceHelp = z.infer<typeof sourceHelpSchema>;

/** El texto en el idioma de la pantalla: la variante, el idioma sin región o el inglés. */
export function helpText(help: SourceHelp, locale: string): string {
  const own = (key: string) => (Object.hasOwn(help.text, key) ? help.text[key] : undefined);
  const [language = locale] = locale.split("-");
  return own(locale) ?? own(language) ?? own("en") ?? "";
}
