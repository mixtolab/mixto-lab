import type { Locale } from "./locales";

export type Messages = typeof import("../../messages/es.json");

/** Interface texts in a language. Spanish is the reference for keys. */
export async function loadMessages(locale: Locale): Promise<Messages> {
  switch (locale) {
    case "es":
      return (await import("../../messages/es.json")).default;
    case "en":
      return (await import("../../messages/en.json")).default;
  }
}
