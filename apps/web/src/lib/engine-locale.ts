/**
 * El formato regional con que escribe **este** motor. El guardado lo validó el servidor, y un
 * navegador puede no traer datos de ese idioma (Chromium no trae `is-IS`): armar el formateador
 * con él falla y se lleva la pantalla. Entonces se escribe como en el idioma del espacio, que todos
 * traen (ADR 0229).
 */
export function engineLocale(formatLocale: string, spaceLocale: string): string {
  return Intl.NumberFormat.supportedLocalesOf([formatLocale]).length > 0
    ? formatLocale
    : spaceLocale;
}
