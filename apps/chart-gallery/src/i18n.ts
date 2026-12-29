import en from "./messages/en.json";
import es from "./messages/es.json";

export type Messages = typeof es;
export const LANGUAGES = ["es", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

export const MESSAGES: Record<Language, Messages> = { es, en };

/** The text of a translated list; if the index does not exist it is a data error. */
export function label(list: readonly string[], index: number): string {
  const found = list[index];
  if (found === undefined) throw new Error(`label ${index} out of range`);
  return found;
}
