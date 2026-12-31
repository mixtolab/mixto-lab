import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { type AppFormat, appFormat } from "./format";
import { screenLocale } from "./screen-locale";

/** What of a workspace changes how things are written on its screens. */
export interface SpaceFormat {
  readonly timezone: string;
  readonly formatLocale: string | null;
}

/**
 * The format on a server screen. Inside a workspace the workspace is passed to it; `null` is for a
 * screen that does not belong to a workspace, and then the server zone applies, which is the one
 * `i18n/request.ts` sets. The argument is mandatory so it is not forgotten.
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
