// next-intl types: the text keys are checked at compile time against the Spanish messages.
import type messages from "../../messages/es.json";
import type { Locale } from "./locales";

declare module "next-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: typeof messages;
  }
}
