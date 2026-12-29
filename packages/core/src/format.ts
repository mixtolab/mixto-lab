/**
 * La función de formato del producto (ADR 0164): el único lugar que convierte un valor en el
 * texto que lee una persona. La usan el servidor y el navegador, así que no importa nada de
 * `node:`. `scripts/check-format.mjs` no deja formatear en otro lado.
 *
 * Se usa en tres pasos: `createFormatter(entorno)` fija el idioma, la zona horaria y la moneda;
 * `.of(formato)` prepara la forma; y la función que devuelve convierte cada valor. El resultado es
 * un texto o la razón por la que no hay texto. Nunca un texto vacío, nunca `NaN` ni `∞`: lo que se
 * muestra en cada razón lo escribe quien llama, desde las claves de idioma.
 *
 * Nada aquí fija un idioma, una zona ni una moneda: llegan en el entorno.
 *
 * El navegador lo carga solo, por `@mixto/core/format` (ADR 0166): por eso **no importa nada en
 * ejecución**, solo tipos. Un import de otro módulo de `core` arrastra Zod a quien lo cargue; lo
 * comprueba `format-leaf.test.ts`.
 */
import type { DatasetColumn, DatasetColumnType } from "./datasets";

/** El tope de decimales de una columna: lo usan el esquema del dataset y el formato. */
export const DATASET_COLUMN_MAX_DECIMALS = 10;

// ── El entorno ─────────────────────────────────────────────────────────────────────────

export interface FormatEnvironment {
  /** Etiqueta BCP 47: `es`, `en-IN`. */
  readonly locale: string;
  /** Zona IANA. Sin ella no se puede escribir un instante (`no_time_zone`). */
  readonly timeZone?: string | undefined;
  /** Código ISO 4217. Sin él no se puede escribir un monto (`no_currency`). */
  readonly currency?: string | undefined;
}

// ── Las formas ─────────────────────────────────────────────────────────────────────────

export const DATE_STYLES = ["short", "medium", "long", "weekday"] as const;
export type DateStyle = (typeof DATE_STYLES)[number];
export const TIME_STYLES = ["short", "medium"] as const;
export type TimeStyle = (typeof TIME_STYLES)[number];
export const DURATION_UNITS = ["milliseconds", "seconds", "minutes", "hours", "days"] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

export const VALUE_FORMAT_KINDS = [
  "number",
  "percent",
  "currency",
  "bytes",
  "date",
  "datetime",
  "time",
  "duration",
] as const;
export type ValueFormatKind = (typeof VALUE_FORMAT_KINDS)[number];

interface NumberShape {
  /** Decimales fijos, de 0 a 10. `null`: los que traiga el valor (en moneda, los de la moneda). */
  readonly decimals: number | null;
  /** Forma compacta: `1,2 M`. Sin decimales fijos, a lo más uno. */
  readonly compact: boolean;
  /** Una variación: lo que sube lleva «+». El cero, y lo que redondea a cero, no lleva signo. */
  readonly signed?: boolean | undefined;
  /**
   * Con `decimals` en `null`, en vez de todos los que traiga: a lo más dos, y en lo que no llega a
   * uno, tres cifras significativas, para que un promedio de 0,000123 no se lea cero (ADR 0261).
   */
  readonly short?: boolean | undefined;
}

export type ValueFormat =
  | ({
      readonly kind: "number";
      /** En qué se mide (`kg`): va después del número. */
      readonly unit?: string | undefined;
      /** `false`: sin separador de miles (un año, un código). */
      readonly grouping?: boolean | undefined;
    } & NumberShape)
  /** El valor es una fracción: `0.25` es 25 %. Así salen `share` y `ratio` del motor. */
  | ({ readonly kind: "percent" } & NumberShape)
  | ({
      readonly kind: "currency";
      /** La moneda de este valor (ISO 4217); sin ella, la del entorno. */
      readonly currency?: string | undefined;
    } & NumberShape)
  /** Un tamaño en bytes, de a 1024. */
  | { readonly kind: "bytes" }
  | { readonly kind: "date"; readonly dateStyle: DateStyle }
  | { readonly kind: "datetime"; readonly dateStyle: DateStyle; readonly timeStyle: TimeStyle }
  | { readonly kind: "time"; readonly timeStyle: TimeStyle }
  /** Un largo de tiempo, contado en `unit`. Se escribe en días, horas, minutos y segundos. */
  | { readonly kind: "duration"; readonly unit: DurationUnit };

/** Lo que un widget cambia encima del ajuste de la columna. Cada dato se cambia por separado. */
export interface FormatOverride {
  readonly kind?: ValueFormatKind | undefined;
  /** `null` vuelve a «los que traiga». */
  readonly decimals?: number | null | undefined;
  readonly compact?: boolean | undefined;
  readonly signed?: boolean | undefined;
  readonly dateStyle?: DateStyle | undefined;
  readonly timeStyle?: TimeStyle | undefined;
  readonly unit?: DurationUnit | undefined;
}

const NUMERIC_TYPES: readonly DatasetColumnType[] = ["integer", "decimal", "float"];

/** ¿Esta forma sirve para un valor de este tipo? Un número no se muestra como fecha. */
export function formatKindFitsType(kind: ValueFormatKind, type: DatasetColumnType): boolean {
  switch (kind) {
    case "date":
      return type === "date" || type === "datetime";
    case "datetime":
      return type === "datetime";
    case "time":
      return type === "time";
    default:
      return NUMERIC_TYPES.includes(type);
  }
}

function kindOfType(type: DatasetColumnType): ValueFormatKind | null {
  if (NUMERIC_TYPES.includes(type)) return "number";
  if (type === "date" || type === "datetime" || type === "time") return type;
  return null;
}

/** Lo que de una columna decide cómo se escribe. Un ajuste que falta es como si fuera `null`. */
export interface FormattedColumn {
  readonly type: DatasetColumnType;
  readonly format?: DatasetColumn["format"] | undefined;
  readonly decimals?: DatasetColumn["decimals"] | undefined;
  readonly currency?: DatasetColumn["currency"] | undefined;
  readonly unit?: DatasetColumn["unit"] | undefined;
  /**
   * La cifra sale de una división (un promedio, una razón, una participación): sus decimales son
   * los de la cuenta, no los de ningún dato. Sin decimales elegidos se escribe corta (ADR 0261).
   */
  readonly divided?: boolean | undefined;
}

/** En qué está una cifra: una moneda o una unidad. */
export interface Magnitude {
  readonly kind: "currency" | "unit";
  readonly name: string;
}

/**
 * En qué está la cifra de una columna, si lo dice: la moneda de un monto o la unidad (ADR 0223).
 * `currency` es la del espacio, la de un monto que no nombra la suya.
 */
export function magnitudeOf(
  column: FormattedColumn,
  currency: string | undefined,
): Magnitude | null {
  if (column.format === "currency") {
    return { kind: "currency", name: column.currency ?? currency ?? "" };
  }
  if (column.format === "number" && column.unit) return { kind: "unit", name: column.unit };
  return null;
}

/**
 * ¿Se pueden sumar, restar o dividir entre sí las cifras de estas columnas? No, si dos dicen estar
 * en cosas distintas (dólares y pesos, kilos y cajas): la cuenta saldría, y no diría nada. Una
 * columna que no dice en qué está no contradice a ninguna. `currency` es la del espacio, la de un
 * monto que no nombra la suya.
 */
export function sameMagnitude(
  columns: readonly (FormattedColumn | undefined)[],
  currency: string | undefined,
): boolean {
  const said = columns.flatMap((column) => {
    const found = column ? magnitudeOf(column, currency) : null;
    return found === null ? [] : [`${found.kind} ${found.name}`];
  });
  return new Set(said).size <= 1;
}

/**
 * La forma con que se muestra una columna: su tipo, encima el ajuste del dataset y encima lo que
 * cambie el widget. Una forma que no sirve para el tipo (la del widget o la guardada) se deja de
 * lado y queda la de abajo. `null`: el tipo no tiene forma (texto, booleano, JSON, binario).
 */
export function resolveFormat(
  column: FormattedColumn,
  override: FormatOverride = {},
): ValueFormat | null {
  const fits = (kind: ValueFormatKind | null | undefined): kind is ValueFormatKind =>
    kind !== null && kind !== undefined && formatKindFitsType(kind, column.type);
  // «Sin separador de miles» es un número: así se le cambia lo demás desde un widget.
  const plain = column.format === "plain";
  const saved = column.format === "plain" ? "number" : column.format;
  const kind = [override.kind, saved, kindOfType(column.type)].find(fits);
  if (kind === undefined) return null;
  const decimals = override.decimals !== undefined ? override.decimals : (column.decimals ?? null);
  const dateStyle = override.dateStyle ?? "medium";
  const shape = {
    decimals,
    compact: override.compact ?? false,
    ...(override.signed ? { signed: true } : {}),
  };
  // Quien elige decimales, en el dataset o en el widget, manda. En un monto rigen los de su moneda.
  const short = column.divided === true && decimals === null ? { short: true } : {};
  switch (kind) {
    case "number":
      return {
        kind,
        ...shape,
        ...short,
        // Un año o un código no se abrevia: «2 mil» ya no dice cuál es. Quien pide abreviar suelta
        // los decimales de la columna (son los del número entero), y aquí el número sigue entero.
        ...(plain
          ? {
              compact: false,
              grouping: false,
              ...(override.compact && decimals === null
                ? { decimals: column.decimals ?? null }
                : {}),
            }
          : {}),
        ...(column.unit ? { unit: column.unit } : {}),
      };
    case "percent":
      return { kind, ...shape, ...short };
    case "currency":
      return { kind, ...shape, ...(column.currency ? { currency: column.currency } : {}) };
    case "bytes":
      return { kind };
    case "date":
      return { kind, dateStyle };
    case "datetime":
      return { kind, dateStyle, timeStyle: override.timeStyle ?? "short" };
    case "time":
      return { kind, timeStyle: override.timeStyle ?? "medium" };
    case "duration":
      return { kind, unit: override.unit ?? "seconds" };
  }
}

// ── El resultado ───────────────────────────────────────────────────────────────────────

/** Por qué no hay texto. Cada una tiene su texto en las claves `format.reasons` de la app. */
export const FORMAT_REASONS = [
  /** Nulo o ausente. */
  "missing",
  "not_a_number",
  "infinite",
  /** El valor no es de la forma pedida: un texto que no es número, un 30 de febrero. */
  "invalid",
  /** Una fecha fuera de los años 0001 a 9999 en la zona pedida. */
  "out_of_range",
  /** Más cifras de las que se pueden escribir sin perder ninguna. */
  "too_large",
  "no_currency",
  "no_time_zone",
] as const;
export type FormatReason = (typeof FORMAT_REASONS)[number];

export type FormatResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: FormatReason };

const done = (text: string): FormatResult => ({ ok: true, text });
const no = (reason: FormatReason): FormatResult => ({ ok: false, reason });

/** El texto de un resultado; lo que no se pudo escribir lo dice `reasonText`. */
export function formatResultText(
  result: FormatResult,
  reasonText: (reason: FormatReason) => string,
): string {
  return result.ok ? result.text : reasonText(result.reason);
}

// ── Números ────────────────────────────────────────────────────────────────────────────

/**
 * Cifras enteras que `Intl` escribe sin problema: desde 310 devuelve `∞`. El corte deja margen
 * para el porcentaje, que corre el punto dos lugares.
 */
const MAX_INTEGER_DIGITS = 300;
/** Un texto más largo que esto no es un número de la fuente (el contrato corta en mil cifras). */
const MAX_NUMBER_TEXT = 2_100;
/** El máximo de decimales que acepta `Intl`. */
const MAX_FRACTION_DIGITS = 100;
/** Cifras significativas de un valor tan chico que sus decimales no caben. */
const TINY_SIGNIFICANT_DIGITS = 17;
/** La forma corta de una cuenta sin decimales elegidos (`short`). */
const SHORT_DECIMALS = 2;
const SHORT_SIGNIFICANT_DIGITS = 3;

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
const FLOAT_TEXT = /^-?\d+(?:\.(\d+))?(?:e([+-]\d+))?$/;

/**
 * Un número listo para `Intl`. Un texto va como texto hasta `Intl`, que lo lee cifra por cifra:
 * pasarlo antes por `Number` le cambiaría las últimas.
 */
interface NumberInput {
  readonly value: number | bigint | `${number}`;
  /** Decimales que trae. */
  readonly fraction: number;
  /** Menor que uno en valor absoluto y distinto de cero. */
  readonly small: boolean;
}

function readNumber(value: unknown): NumberInput | FormatReason {
  if (value === null || value === undefined) return "missing";
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "not_a_number";
    if (!Number.isFinite(value)) return "infinite";
    if (Math.abs(value) >= 10 ** MAX_INTEGER_DIGITS) return "too_large";
    const match = FLOAT_TEXT.exec(String(value));
    const exponent = Number(match?.[2] ?? 0);
    return {
      value,
      fraction: Math.max(0, (match?.[1]?.length ?? 0) - exponent),
      small: value !== 0 && Math.abs(value) < 1,
    };
  }
  if (typeof value === "bigint") {
    const digits = String(value < 0n ? -value : value);
    return digits.length > MAX_INTEGER_DIGITS ? "too_large" : { value, fraction: 0, small: false };
  }
  if (typeof value !== "string") return "invalid";
  if (value === "NaN") return "not_a_number";
  if (value === "Infinity" || value === "-Infinity") return "infinite";
  if (value.length > MAX_NUMBER_TEXT) return "too_large";
  if (!isPlainNumber(value)) return "invalid";
  const [whole = "", fraction = ""] = value.replace("-", "").split(".");
  const integer = whole.replace(/^0+/, "");
  if (integer.length > MAX_INTEGER_DIGITS) return "too_large";
  return { value, fraction: fraction.length, small: integer === "" && /[1-9]/.test(fraction) };
}

function isPlainNumber(text: string): text is `${number}` {
  return PLAIN_NUMBER.test(text);
}

type NumberFormatSpec = Extract<ValueFormat, { kind: "number" | "percent" | "currency" }>;

function numberFormatter(
  environment: FormatEnvironment,
  format: NumberFormatSpec,
): (value: unknown) => FormatResult {
  const { decimals, compact, kind, signed } = format;
  if (
    decimals !== null &&
    (!Number.isInteger(decimals) || decimals < 0 || decimals > DATASET_COLUMN_MAX_DECIMALS)
  ) {
    throw new RangeError(
      `decimals must be a whole number from 0 to ${DATASET_COLUMN_MAX_DECIMALS}`,
    );
  }
  const currency = (format.kind === "currency" && format.currency) || environment.currency;
  const unit = format.kind === "number" ? format.unit : undefined;
  if (kind === "currency" && currency === undefined) {
    return (value) => {
      const input = readNumber(value);
      return no(typeof input === "string" ? input : "no_currency");
    };
  }
  const base: Intl.NumberFormatOptions = {
    // Un cero negativo, o lo que redondea a cero, se escribe sin signo.
    signDisplay: signed ? "exceptZero" : "negative",
    ...(kind === "percent" ? { style: "percent" } : {}),
    ...(kind === "currency" ? { style: "currency", currency } : {}),
    ...(compact ? { notation: "compact" } : {}),
    ...(format.kind === "number" && format.grouping === false ? { useGrouping: false } : {}),
  };
  const make = (options: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat(environment.locale, { ...base, ...options });
  const exactly = (digits: number) =>
    make({ minimumFractionDigits: digits, maximumFractionDigits: digits });

  // Lo que no depende del valor se arma una sola vez.
  let fixed: Intl.NumberFormat | null = null;
  if (decimals !== null) fixed = exactly(decimals);
  else if (compact) fixed = make({ minimumFractionDigits: 0, maximumFractionDigits: 1 });
  else if (kind === "currency") fixed = make({});
  // «Los que traiga»: uno por cantidad de decimales. A lo más 101, de 0 a 100.
  const byDigits = new Map<number, Intl.NumberFormat>();
  let tiny: Intl.NumberFormat | null = null;

  /** La forma corta: `under` dice si lo que se va a escribir no llega a uno. */
  const twoDecimals =
    fixed === null && format.short ? make({ maximumFractionDigits: SHORT_DECIMALS }) : null;
  const threeDigits =
    twoDecimals === null ? null : make({ maximumSignificantDigits: SHORT_SIGNIFICANT_DIGITS });
  const under = (input: NumberInput) =>
    Math.abs(Number(input.value)) * (kind === "percent" ? 100 : 1) < 1;

  const asItComes = (input: NumberInput): Intl.NumberFormat => {
    const digits = Math.max(0, input.fraction - (kind === "percent" ? 2 : 0));
    // Más decimales de los que caben: redondear un valor menor que uno lo dejaría en cero.
    if (digits > MAX_FRACTION_DIGITS && input.small) {
      tiny ??= make({ notation: "scientific", maximumSignificantDigits: TINY_SIGNIFICANT_DIGITS });
      return tiny;
    }
    const capped = Math.min(digits, MAX_FRACTION_DIGITS);
    let found = byDigits.get(capped);
    if (!found) {
      found = exactly(capped);
      byDigits.set(capped, found);
    }
    return found;
  };

  return (value) => {
    const input = readNumber(value);
    if (typeof input === "string") return no(input);
    const short = twoDecimals && threeDigits && (under(input) ? threeDigits : twoDecimals);
    const text = (fixed ?? short ?? asItComes(input)).format(input.value);
    // Espacio duro: la unidad no queda sola en otra línea.
    return done(unit === undefined ? text : `${text}\u00a0${unit}`);
  };
}

// ── Tamaños ────────────────────────────────────────────────────────────────────────────

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

function bytesFormatter(environment: FormatEnvironment): (value: unknown) => FormatResult {
  const formats = BYTE_UNITS.map(
    (unit, step) =>
      new Intl.NumberFormat(environment.locale, {
        style: "unit",
        unit,
        unitDisplay: "short",
        maximumFractionDigits: step === 0 ? 0 : 1,
      }),
  );
  return (value) => {
    const input = readNumber(value);
    if (typeof input === "string") return no(input);
    // Con un decimal de la unidad, la precisión de `Number` sobra.
    let size = Number(input.value);
    if (size < 0) return no("invalid");
    let step = 0;
    while (size >= 1024 && step < BYTE_UNITS.length - 1) {
      size /= 1024;
      step += 1;
    }
    const format = formats[step];
    return format ? done(format.format(size)) : no("invalid");
  };
}

// ── Duraciones ─────────────────────────────────────────────────────────────────────────

const UNIT_MS: Record<DurationUnit, number> = {
  milliseconds: 1,
  seconds: 1_000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
};

const DURATION_PARTS = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1_000],
  ["millisecond", 1],
] as const;

/**
 * Sin `Intl.DurationFormat`: no está en todos los navegadores que corre la app. Cada parte es una
 * unidad de `Intl.NumberFormat` y la lista las junta como el idioma junta medidas.
 */
function durationFormatter(
  environment: FormatEnvironment,
  unit: DurationUnit,
): (value: unknown) => FormatResult {
  const parts = DURATION_PARTS.map(([name, size]) => ({
    name,
    size,
    format: new Intl.NumberFormat(environment.locale, {
      style: "unit",
      unit: name,
      unitDisplay: "short",
    }),
  }));
  const list = new Intl.ListFormat(environment.locale, { type: "unit", style: "narrow" });
  // El signo menos del idioma, con las marcas de dirección que lo acompañen.
  const negative = new Intl.NumberFormat(environment.locale).formatToParts(-1);
  const minus = negative
    .slice(
      0,
      negative.findIndex((part) => part.type === "integer"),
    )
    .map((part) => part.value)
    .join("");
  return (value) => {
    const input = readNumber(value);
    if (typeof input === "string") return no(input);
    // Al milisegundo más cercano.
    const total = Math.round(Number(input.value) * UNIT_MS[unit]);
    if (!Number.isSafeInteger(total)) return no("too_large");
    let rest = Math.abs(total);
    const found: { amount: number; format: Intl.NumberFormat }[] = [];
    for (const { size, format } of parts) {
      const amount = Math.floor(rest / size);
      rest -= amount * size;
      if (amount > 0) found.push({ amount, format });
    }
    if (found.length === 0) {
      // El cero se dice en la unidad en que se contó: «0 ms» no es lo mismo que «0 s».
      const own = parts.find((part) => `${part.name}s` === unit);
      return own ? done(own.format.format(0)) : no("invalid");
    }
    const written = found.map(({ amount, format }) => format.format(amount));
    if (total >= 0) return done(list.format(written));
    // El signo va una sola vez, en la primera parte. Hay idiomas que escriben «un día» con una
    // palabra, sin número: ahí `Intl` se come el signo, y se le antepone el de ese idioma.
    const [first] = found;
    if (!first) return done(list.format(written));
    const signed = first.format.formatToParts(-first.amount);
    written[0] = signed.some((part) => part.type === "minusSign")
      ? signed.map((part) => part.value).join("")
      : `${minus}${written[0]}`;
    return done(list.format(written));
  };
}

// ── Fechas y horas ─────────────────────────────────────────────────────────────────────

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_TEXT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z)?$/;
const TIME_TEXT = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/;

/** El instante UTC de una hora de reloj, o `null` si esa fecha u hora no existe. */
function utcOf(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): Date | null {
  if (year < 1 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(0);
  // `setUTCFullYear` no lee un año menor a 100 como del siglo veinte.
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

/**
 * Lo que hay que escribir y en qué zona: un instante se convierte a la zona del entorno; una fecha
 * sin hora y una hora de reloj sin zona se escriben como vienen (en UTC, donde nada las corre).
 */
type Moment =
  | { readonly instant: boolean; readonly date: Date; readonly hasTime: boolean }
  | FormatReason;

function readMoment(value: unknown): Moment {
  if (value === null || value === undefined) return "missing";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? "invalid"
      : { instant: true, date: value, hasTime: true };
  }
  if (typeof value !== "string") return "invalid";
  const day = DATE_TEXT.exec(value);
  if (day) {
    const date = utcOf(Number(day[1]), Number(day[2]), Number(day[3]));
    return date ? { instant: false, date, hasTime: false } : "invalid";
  }
  const full = DATETIME_TEXT.exec(value);
  if (!full) return "invalid";
  const [, y, mo, d, h, mi, s, zone] = full;
  const date = utcOf(Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s));
  return date ? { instant: zone === "Z", date, hasTime: true } : "invalid";
}

/** Los primeros días del año 1: en una zona al oeste de UTC todavía son del año anterior. */
const EARLIEST_SAFE_MS = Date.parse("0001-01-03T00:00:00Z");

function yearInRange(date: Date, timeZone: string): boolean {
  const utcYear = date.getUTCFullYear();
  if (utcYear < 0 || utcYear > 9999) return false;
  if (date.getTime() >= EARLIEST_SAFE_MS) return true;
  const era = new Intl.DateTimeFormat("en-u-ca-gregory", {
    timeZone,
    era: "short",
    year: "numeric",
  })
    .formatToParts(date)
    .find((part) => part.type === "era")?.value;
  return era === "AD";
}

function dateFormatter(
  environment: FormatEnvironment,
  format: Extract<ValueFormat, { kind: "date" | "datetime" }>,
): (value: unknown) => FormatResult {
  const options: Intl.DateTimeFormatOptions = {
    // Hay idiomas cuyo calendario de siempre es otro: las fechas son las de la fuente.
    calendar: "gregory",
    ...(format.dateStyle === "weekday" ? { weekday: "long" } : { dateStyle: format.dateStyle }),
  };
  if (format.kind === "datetime") {
    if (format.dateStyle === "weekday") {
      // `Intl` no junta el día de la semana suelto con un estilo de hora.
      throw new RangeError("a weekday format has no time");
    }
    options.timeStyle = format.timeStyle;
  }
  const wall = new Intl.DateTimeFormat(environment.locale, { ...options, timeZone: "UTC" });
  const { timeZone } = environment;
  const zoned =
    timeZone === undefined
      ? null
      : new Intl.DateTimeFormat(environment.locale, { ...options, timeZone });
  return (value) => {
    const moment = readMoment(value);
    if (typeof moment === "string") return no(moment);
    // Una fecha sin hora no tiene una hora que mostrar, y no se inventa la medianoche.
    if (format.kind === "datetime" && !moment.hasTime) return no("invalid");
    if (!moment.instant) return done(wall.format(moment.date));
    if (zoned === null || timeZone === undefined) return no("no_time_zone");
    if (!yearInRange(moment.date, timeZone)) return no("out_of_range");
    return done(zoned.format(moment.date));
  };
}

function timeFormatter(
  environment: FormatEnvironment,
  timeStyle: TimeStyle,
): (value: unknown) => FormatResult {
  const format = new Intl.DateTimeFormat(environment.locale, { timeStyle, timeZone: "UTC" });
  // El fin del día, `24:00:00`, es otra hora que la medianoche con que empieza.
  const endOfDay = new Intl.DateTimeFormat(environment.locale, {
    hour: "2-digit",
    minute: "2-digit",
    ...(timeStyle === "medium" ? { second: "2-digit" } : {}),
    hourCycle: "h23",
    timeZone: "UTC",
  });
  const twentyFour = new Intl.NumberFormat(environment.locale, { useGrouping: false });
  return (value) => {
    if (value === null || value === undefined) return no("missing");
    const match = typeof value === "string" ? TIME_TEXT.exec(value) : null;
    if (!match) return no("invalid");
    const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (hour === 24 && minute === 0 && second === 0 && !/[1-9]/.test(match[4] ?? "")) {
      return done(
        endOfDay
          .formatToParts(new Date(0))
          .map((part) => (part.type === "hour" ? twentyFour.format(24) : part.value))
          .join(""),
      );
    }
    const date = utcOf(1970, 1, 1, hour, minute, second);
    return date ? done(format.format(date)) : no("invalid");
  };
}

// ── Hace cuánto ────────────────────────────────────────────────────────────────────────

const RELATIVE_STEPS = [
  ["second", 1, 60],
  ["minute", 60, 3_600],
  ["hour", 3_600, 86_400],
  ["day", 86_400, 7 * 86_400],
  ["week", 7 * 86_400, (365 / 12) * 86_400],
  ["month", (365 / 12) * 86_400, 365 * 86_400],
  ["year", 365 * 86_400, Number.POSITIVE_INFINITY],
] as const;

// ── Los rótulos de un eje de fechas ────────────────────────────────────────────────────

/**
 * Los rótulos de un eje que reparte fechas sin hora: lo que se repite se dice una vez. Con todas
 * las fechas en el primero de enero va solo el año; con todas en el primero de un mes, el mes; si
 * no, el día y el mes. El año acompaña solo al primer rótulo cuando todas son del mismo (el primero
 * siempre se dibuja) y a todos cuando hay varios. `null` si alguna no es una fecha sin hora: el
 * eje la escribe con su forma. Solo cambia el rótulo: el aviso dice la fecha entera.
 */
function dateAxisLabels(
  locale: string,
  values: readonly unknown[],
): ((value: unknown) => string) | null {
  const dates: Date[] = [];
  for (const value of values) {
    const moment = readMoment(value);
    if (typeof moment === "string" || moment.instant || moment.hasTime) return null;
    dates.push(moment.date);
  }
  const [first] = dates;
  if (first === undefined) return null;
  const base: Intl.DateTimeFormatOptions = { calendar: "gregory", timeZone: "UTC" };
  const firstOfMonth = dates.every((date) => date.getUTCDate() === 1);
  const unit: Intl.DateTimeFormatOptions = firstOfMonth
    ? { month: "short" }
    : { day: "numeric", month: "short" };
  const short = new Intl.DateTimeFormat(locale, { ...base, ...unit });
  const full = new Intl.DateTimeFormat(locale, { ...base, ...unit, year: "numeric" });
  const years = firstOfMonth && dates.every((date) => date.getUTCMonth() === 0);
  const year = new Intl.DateTimeFormat(locale, { ...base, year: "numeric" });
  const oneYear = dates.every((date) => date.getUTCFullYear() === first.getUTCFullYear());
  return (value) => {
    const moment = readMoment(value);
    if (typeof moment === "string") return "";
    if (years) return year.format(moment.date);
    const same = moment.date.getTime() === first.getTime();
    return (oneYear && !same ? short : full).format(moment.date);
  };
}

// ── Un número escrito por una persona ──────────────────────────────────────────────────

export interface WrittenNumbers {
  /** El número escrito como lo escribe `locale`, o `null` si no se escribe así. */
  read(text: string): number | null;
  /** Un número de muestra escrito así, para decir qué se espera. */
  readonly example: string;
  /** Con qué se separan los decimales: una lista de números no puede separar con lo mismo. */
  readonly decimal: string;
}

/**
 * Lee números escritos en un campo como se muestran en pantalla (ADR 0229): con los dígitos, el
 * separador de miles y el de decimales de `locale`. Es estricto: los miles valen solo donde ese
 * idioma los pone, porque «1.5» en uno que escribe los miles con punto no es ni 1,5 ni 15.
 */
export function writtenNumbers(locale: string): WrittenNumbers {
  const format = new Intl.NumberFormat(locale, { useGrouping: "always" });
  const parts = format.formatToParts(1234567.5);
  const group = parts.find((part) => part.type === "group")?.value ?? "";
  const decimal = parts.find((part) => part.type === "decimal")?.value ?? ".";
  const digits = Array.from({ length: 10 }, (_, digit) => format.format(digit));
  // Algunos idiomas separan los miles con un espacio duro: al escribir vale cualquier espacio.
  const spaced = (text: string) => text.replace(/\s/g, " ");
  const read = (written: string): number | null => {
    let text = spaced(written.trim()).replaceAll("\u2212", "-");
    for (const [value, digit] of digits.entries()) text = text.replaceAll(digit, String(value));
    const negative = text.startsWith("-");
    if (negative) text = text.slice(1);
    const [whole = "", fraction, ...rest] = text.split(decimal);
    if (rest.length > 0 || (fraction !== undefined && !/^\d+$/.test(fraction))) return null;
    const bare = group === "" ? whole : whole.replaceAll(spaced(group), "");
    if (!/^\d+$/.test(bare)) return null;
    if (bare !== whole) {
      let grouped = spaced(format.format(BigInt(bare)));
      for (const [value, digit] of digits.entries()) {
        grouped = grouped.replaceAll(digit, String(value));
      }
      if (grouped !== whole) return null;
    }
    const value = Number(`${negative ? "-" : ""}${bare}${fraction ? `.${fraction}` : ""}`);
    return Number.isFinite(value) ? value : null;
  };
  return { read, example: format.format(1234.5), decimal };
}

// ── El formato regional ────────────────────────────────────────────────────────────────

/** Idioma, escritura si hace falta y país o región: `es`, `es-CL`, `es-419`, `sr-Latn-RS`. */
const FORMAT_LOCALE_SHAPE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/;

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * ¿Se pueden escribir números y fechas como se escriben en esta etiqueta? Solo si `Intl` trae
 * datos propios de ella: con una que no conoce (`es-JP`) usaría otra en silencio.
 */
export function isFormatLocale(tag: string): boolean {
  if (!FORMAT_LOCALE_SHAPE.test(tag)) return false;
  return new Intl.NumberFormat(tag).resolvedOptions().locale === tag;
}

export interface FormatLocale {
  readonly tag: string;
  readonly language: string;
  readonly region: string;
}

/**
 * Los formatos regionales que se pueden elegir: por cada país o región, el de su idioma más
 * probable y los de los idiomas pedidos, si hay datos. La lista sale de los datos de `Intl` de
 * quien la pide: aquí no se escribe ningún país (ADR 0229).
 */
export function formatLocales(languages: readonly string[]): FormatLocale[] {
  const known = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
  const found: FormatLocale[] = [];
  for (const first of LETTERS) {
    for (const second of LETTERS) {
      const region = `${first}${second}`;
      if (known.of(region) === undefined) continue;
      // Un código que ya no se usa lleva a otro (`BU` es `MM`): no se ofrece dos veces.
      if (Intl.getCanonicalLocales(`und-${region}`)[0] !== `und-${region}`) continue;
      const likely = new Intl.Locale("und", { region }).maximize().language;
      for (const language of new Set([likely, ...languages])) {
        const tag = `${language}-${region}`;
        if (isFormatLocale(tag)) found.push({ tag, language, region });
      }
    }
  }
  return found;
}

// ── Los nombres del calendario ─────────────────────────────────────────────────────────

/**
 * Los nombres de los días, de lunes a domingo, y de los meses, de enero a diciembre, en un idioma:
 * para elegir en una lista con qué día parte la semana o qué mes abre el año.
 */
export function calendarNames(locale: string): {
  readonly weekdays: readonly string[];
  readonly months: readonly string[];
} {
  const options = { calendar: "gregory", timeZone: "UTC" } as const;
  const weekday = new Intl.DateTimeFormat(locale, { ...options, weekday: "long" });
  const month = new Intl.DateTimeFormat(locale, { ...options, month: "long" });
  // El 1 de enero de 2024 fue lunes.
  return {
    weekdays: Array.from({ length: 7 }, (_, at) => weekday.format(Date.UTC(2024, 0, 1 + at))),
    months: Array.from({ length: 12 }, (_, at) => month.format(Date.UTC(2024, at, 1))),
  };
}

/** Lo que escribe la hoja de un mes (ADR 0292). Cada día va como `AAAA-MM-DD`, sin zona. */
export interface CalendarWriter {
  /** El mes y el año del día: «septiembre de 2026». */
  month(day: string): string;
  /** El día de la semana en una letra o dos, para la cabecera de la hoja. */
  weekdayShort(day: string): string;
  /** El día de la semana entero, para quien lee la cabecera con un lector de pantalla. */
  weekdayLong(day: string): string;
  /** El número del día en el mes, con los números del idioma. */
  dayNumber(day: string): string;
  /** La fecha entera, con el día de la semana: lo que dice un lector de pantalla en cada día. */
  full(day: string): string;
  /** La fecha como se lee en un campo: «14 dic 2026». */
  date(day: string): string;
  /** El año del día: «2026». */
  year(day: string): string;
  /** Un período corto, con o sin año: «14–20 dic». Con un solo día, ese día. */
  range(from: string, to: string, withYear: boolean): string;
}

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** El día `AAAA-MM-DD` como el instante de su medianoche en UTC; `null` si no es un día. */
function calendarDate(day: string): Date | null {
  const match = CALENDAR_DAY.exec(day);
  if (!match) return null;
  const [year, month, dayOfMonth] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const date = new Date(0);
  // `setUTCFullYear` y no `Date.UTC`, que lee los años 0 a 99 como 1900 a 1999.
  date.setUTCFullYear(year, month, dayOfMonth);
  // Un 30 de febrero pasaría a marzo: no es un día.
  const same =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month &&
    date.getUTCDate() === dayOfMonth;
  return same ? date : null;
}

/** Escribe un período de calendario en un idioma; lo que no es un día se devuelve tal cual. */
function rangeWriter(locale: string): CalendarWriter["range"] {
  const make = (withYear: boolean) => {
    const options: Intl.DateTimeFormatOptions = {
      day: "numeric",
      month: "short",
      ...(withYear ? { year: "numeric" } : {}),
      calendar: "gregory",
      timeZone: "UTC",
    };
    try {
      return new Intl.DateTimeFormat(locale, options);
    } catch {
      return new Intl.DateTimeFormat(undefined, options);
    }
  };
  const short = make(false);
  const long = make(true);
  return (from, to, withYear) => {
    const start = calendarDate(from);
    const end = calendarDate(to);
    if (start === null || end === null) return `${from} – ${to}`;
    return (withYear ? long : short).formatRange(start, end);
  };
}

/**
 * Las formas de escribir la hoja de un mes en un idioma. Las fechas son de calendario, sin hora:
 * se escriben en UTC para que ninguna zona las corra de día. Un idioma mal escrito no tumba la
 * pantalla: se escribe con el del equipo, que es lo que hace `Intl` con un idioma que no conoce.
 * Lo que no es un día se devuelve tal cual.
 */
export function calendarWriter(locale: string): CalendarWriter {
  const make = (options: Intl.DateTimeFormatOptions): ((day: string) => string) => {
    const all = { ...options, calendar: "gregory", timeZone: "UTC" } as const;
    let format: Intl.DateTimeFormat;
    try {
      format = new Intl.DateTimeFormat(locale, all);
    } catch {
      format = new Intl.DateTimeFormat(undefined, all);
    }
    return (day) => {
      const date = calendarDate(day);
      return date === null ? day : format.format(date);
    };
  };
  return {
    month: make({ month: "long", year: "numeric" }),
    weekdayShort: make({ weekday: "narrow" }),
    weekdayLong: make({ weekday: "long" }),
    dayNumber: make({ day: "numeric" }),
    full: make({ dateStyle: "full" }),
    date: make({ dateStyle: "medium" }),
    year: make({ year: "numeric" }),
    range: rangeWriter(locale),
  };
}

// ── El formateador ─────────────────────────────────────────────────────────────────────

export interface Formatter {
  /**
   * La zona con que escribe un instante. Quien necesite hacer cuentas en esa misma zona (las
   * marcas de un eje de tiempo, ADR 0169) la toma de aquí: así no hay dos que puedan no coincidir.
   */
  readonly timeZone: string | undefined;
  /** La función que escribe valores con una forma. Armarla es lo caro: se guarda y se reusa. */
  of(format: ValueFormat): (value: unknown) => FormatResult;
  /** Los rótulos de un eje de fechas sin hora, sin repetir el año (`dateAxisLabels`). */
  dateAxis(values: readonly unknown[]): ((value: unknown) => string) | null;
  /** «hace 3 minutos», «en 2 días»: de `value` (un instante) respecto de `now`. */
  relative(value: unknown, now: Date): FormatResult;
  /** «a, b y c». */
  list(items: readonly string[]): string;
}

/**
 * Un entorno mal escrito es un error de configuración y se dice al armar el formateador. Un idioma
 * que `Intl` no conoce se rechaza: si no, usaría en silencio el de la máquina, que en el servidor
 * y en el navegador es distinto.
 */
export function createFormatter(environment: FormatEnvironment): Formatter {
  const { locale, timeZone, currency } = environment;
  if (Intl.NumberFormat.supportedLocalesOf([locale]).length === 0) {
    throw new RangeError(`unsupported locale: ${locale}`);
  }
  // Lanza `RangeError` con una zona que no existe.
  if (timeZone !== undefined) new Intl.DateTimeFormat(locale, { timeZone });
  if (currency !== undefined && !/^[A-Z]{3}$/.test(currency)) {
    throw new RangeError(`not an ISO 4217 currency code: ${currency}`);
  }
  return {
    timeZone,
    dateAxis: (values) => dateAxisLabels(locale, values),
    of(format) {
      switch (format.kind) {
        case "number":
        case "percent":
        case "currency":
          return numberFormatter(environment, format);
        case "bytes":
          return bytesFormatter(environment);
        case "duration":
          return durationFormatter(environment, format.unit);
        case "date":
        case "datetime":
          return dateFormatter(environment, format);
        case "time":
          return timeFormatter(environment, format.timeStyle);
      }
    },
    relative(value, now) {
      const moment = readMoment(value);
      if (typeof moment === "string") return no(moment);
      // Solo un instante está a una distancia de otro.
      if (!moment.instant || Number.isNaN(now.getTime())) return no("invalid");
      const seconds = (moment.date.getTime() - now.getTime()) / 1000;
      // Las mismas unidades y el mismo redondeo que usaba la interfaz con next-intl.
      const step = RELATIVE_STEPS.find(([, , below]) => Math.abs(seconds) < below);
      if (!step) return no("invalid");
      const [unit, size] = step;
      return done(
        new Intl.RelativeTimeFormat(locale, {
          numeric: unit === "second" ? "auto" : "always",
        }).format(Math.round(seconds / size), unit),
      );
    },
    list(items) {
      return new Intl.ListFormat(locale, { type: "conjunction" }).format(items);
    },
  };
}

/**
 * La función como la usa quien dibuja en un navegador. La zona de un espacio la valida el
 * servidor, y el navegador de alguien puede ser más viejo y no conocerla. Eso no puede tumbar la
 * pantalla: se sigue sin zona, y cada instante dice «sin zona horaria» en vez de mostrarse en
 * otra. Un idioma o una moneda mal escritos sí fallan.
 */
export function tolerantFormatter(environment: FormatEnvironment): Formatter {
  try {
    return createFormatter(environment);
  } catch (error) {
    if (!(error instanceof RangeError) || environment.timeZone === undefined) throw error;
    return createFormatter({ ...environment, timeZone: undefined });
  }
}

// ── El número como queda escrito ───────────────────────────────────────────────────────

/** Un escritor sin idioma por cantidad de decimales: a lo más uno por cada valor de 0 a 100. */
const roundingWriters = new Map<number, Intl.NumberFormat>();

/**
 * El número que se lee en el texto de un número escrito con `decimals` decimales fijos:
 * `roundAsWritten(0.0004, 3)` es `0`, porque `0,0004` con tres decimales se escribe `0,000`. Sirve
 * para decidir con lo que la persona lee (la flecha de una variación, si una meta se cumplió) y no
 * con lo que dio la cuenta (ADR 0184). Redondea con `Intl` y su modo de fábrica, el mismo con que
 * esta función escribe; un porcentaje con `d` decimales es su fracción con `d + 2`. Un cero
 * negativo es cero; lo que no es un número finito, o unos decimales fuera de 0 a 100, se devuelve
 * igual.
 */
export function roundAsWritten(value: number, decimals: number): number {
  if (
    !Number.isFinite(value) ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > MAX_FRACTION_DIGITS
  ) {
    return value;
  }
  let writer = roundingWriters.get(decimals);
  if (!writer) {
    writer = new Intl.NumberFormat("en", {
      numberingSystem: "latn",
      useGrouping: false,
      minimumFractionDigits: 0,
      maximumFractionDigits: decimals,
    });
    roundingWriters.set(decimals, writer);
  }
  const read = Number(writer.format(value));
  return read === 0 ? 0 : read;
}
