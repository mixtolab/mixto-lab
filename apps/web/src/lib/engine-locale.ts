/**
 * The regional format **this** engine writes with. The saved one was validated by the server, and a
 * browser may not carry data for that language (Chromium does not carry `is-IS`): building the
 * formatter with it fails and takes down the screen. Then it is written as in the workspace
 * language, which all carry (ADR 0229).
 */
export function engineLocale(formatLocale: string, spaceLocale: string): string {
  return Intl.NumberFormat.supportedLocalesOf([formatLocale]).length > 0
    ? formatLocale
    : spaceLocale;
}
