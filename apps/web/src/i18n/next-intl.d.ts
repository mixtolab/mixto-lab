// Tipos de next-intl: las claves de texto se comprueban al compilar contra los mensajes en español.
import type messages from "../../messages/es.json";
import type { Locale } from "./locales";

declare module "next-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: typeof messages;
  }
}
