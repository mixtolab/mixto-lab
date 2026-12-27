/**
 * La función de formato de `@mixto/core` (ADR 0164) como la usa la interfaz: devuelve el texto, y
 * lo que no se puede escribir lo dice con las claves `format.reasons`. El idioma es el de la
 * pantalla; la zona horaria, la que se le pase (la del espacio, dentro de uno).
 */
import {
  type DateStyle,
  type FormatEnvironment,
  type FormatReason,
  type FormatResult,
  formatResultText,
  type TimeStyle,
  tolerantFormatter,
  type ValueFormat,
} from "@mixto/core/format";

/**
 * Con qué formato regional se escriben los datos de un espacio: el que se eligió en sus ajustes y,
 * si nadie eligió uno, el de su idioma (ADR 0229).
 */
export function dataLocale(space: { locale: string; formatLocale: string | null }): string {
  return space.formatLocale ?? space.locale;
}

/**
 * El de las pantallas de la app: el idioma de la pantalla, con la región del espacio cuando es de
 * ese mismo idioma. Así una frase y la fecha que lleva no salen en idiomas distintos.
 */
export function screenLocale(uiLocale: string, formatLocale: string | null): string {
  if (formatLocale === null) return uiLocale;
  return new Intl.Locale(formatLocale).language === uiLocale ? formatLocale : uiLocale;
}

export interface AppFormat {
  /** Una fecha y hora. */
  dateTime(value: Date | string, dateStyle: DateStyle, timeStyle: TimeStyle): string;
  /** Solo la fecha: de un instante, el día en la zona. */
  date(value: Date | string, dateStyle: DateStyle): string;
  /** «hace 3 minutos». */
  relative(value: Date | string, now: Date): string;
  /** Un número; sin `decimals`, los que traiga. */
  number(value: unknown, decimals?: number): string;
  /** Una fracción como porcentaje. */
  percent(value: unknown, decimals?: number): string;
  /** Una variación: una fracción como porcentaje, con «+» cuando sube. */
  change(value: unknown): string;
  bytes(value: unknown): string;
  /** Un largo de tiempo en milisegundos o en segundos. */
  duration(value: unknown, unit: "milliseconds" | "seconds"): string;
  list(items: readonly string[]): string;
}

export function appFormat(
  environment: FormatEnvironment,
  reasonText: (reason: FormatReason) => string,
): AppFormat {
  const formatter = tolerantFormatter(environment);
  const text = (result: FormatResult) => formatResultText(result, reasonText);
  const write = (format: ValueFormat, value: unknown) => text(formatter.of(format)(value));
  return {
    dateTime: (value, dateStyle, timeStyle) =>
      write({ kind: "datetime", dateStyle, timeStyle }, value),
    date: (value, dateStyle) => write({ kind: "date", dateStyle }, value),
    relative: (value, now) => text(formatter.relative(value, now)),
    number: (value, decimals) =>
      write({ kind: "number", decimals: decimals ?? null, compact: false }, value),
    percent: (value, decimals) =>
      write({ kind: "percent", decimals: decimals ?? null, compact: false }, value),
    change: (value) =>
      write({ kind: "percent", decimals: null, compact: false, signed: true }, value),
    bytes: (value) => write({ kind: "bytes" }, value),
    duration: (value, unit) => write({ kind: "duration", unit }, value),
    list: (items) => formatter.list(items),
  };
}
