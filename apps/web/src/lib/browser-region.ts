/**
 * The regional format of whoever is at the screen, only if the browser says which country it is from:
 * none is invented. An app on a Mac names all of Latin America instead of the country (WebKit hides the
 * rest), and with that an amount comes out with the format of Mexico. There the time zone gives it.
 */
import { formatLocales, isFormatLocale } from "@mixto/core/format";
import { zoneName } from "@mixto/core/zone-clock";

export function regionalFormat(browserLanguage: string, timeZone: string): string | null {
  try {
    const { language, region } = new Intl.Locale(browserLanguage);
    if (region === undefined) return null;
    // Three digits are a part of the world and not a country.
    if (/^\d{3}$/.test(region)) return ofTheZone(language, timeZone);
    const tag = `${language}-${region}`;
    return isFormatLocale(tag) ? tag : null;
  } catch {
    return null;
  }
}

function ofTheZone(language: string, timeZone: string): string | null {
  // Not every engine lists a zone with the name it gives to it.
  const zone = zoneName(timeZone);
  const found = formatLocales([language]).find(
    (each) => each.language === language && zonesOf(each.region).some((z) => zoneName(z) === zone),
  );
  return found?.tag ?? null;
}

function zonesOf(region: string): readonly string[] {
  const place = new Intl.Locale(`und-${region}`) as Intl.Locale & {
    getTimeZones?: () => string[] | undefined;
    timeZones?: string[];
  };
  return place.getTimeZones?.() ?? place.timeZones ?? [];
}
