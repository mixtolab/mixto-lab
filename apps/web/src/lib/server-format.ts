import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { type AppFormat, appFormat, screenLocale } from "./format";

/** Lo que de un espacio cambia cómo se escribe en sus pantallas. */
export interface SpaceFormat {
  readonly timezone: string;
  readonly formatLocale: string | null;
}

/**
 * El formato en una pantalla del servidor. Dentro de un espacio se le pasa el espacio; `null` es
 * para una pantalla que no es de un espacio, y entonces vale la zona del servidor, que es la que
 * fija `i18n/request.ts`. El argumento es obligatorio para que no se olvide.
 */
export async function getAppFormat(space: SpaceFormat | null): Promise<AppFormat> {
  const [uiLocale, fallback, reasons] = await Promise.all([
    getLocale(),
    getTimeZone(),
    getTranslations("format.reasons"),
  ]);
  return appFormat(
    {
      locale: screenLocale(uiLocale, space?.formatLocale ?? null),
      timeZone: space?.timezone ?? fallback,
    },
    (reason) => reasons(reason),
  );
}
