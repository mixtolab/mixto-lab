import type { Locale } from "./locales";

export type Messages = typeof import("../../messages/es.json");

/** Textos de la interfaz en un idioma. El español es la referencia de claves. */
export async function loadMessages(locale: Locale): Promise<Messages> {
  switch (locale) {
    case "es":
      return (await import("../../messages/es.json")).default;
    case "en":
      return (await import("../../messages/en.json")).default;
  }
}
