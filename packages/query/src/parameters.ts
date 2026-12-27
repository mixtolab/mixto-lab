/**
 * Parámetros declarados y sus valores. Quien escribe la consulta declara cada parámetro con su
 * tipo, si es obligatorio, su valor por defecto y su validación; quien la usa (una página, el
 * editor, el agente) manda los valores. Aquí se revisan esos valores y se dejan en la forma
 * única de su tipo común, listos para viajar aparte del texto de la consulta.
 *
 * La declaración es la que guarda un conjunto de datos, como la lee el motor: `QueryParameter`,
 * del documento `dataset-definition` de `@mixto/core` (tarea 12 de F1), sin lo que solo dice la
 * definición (la columna de un rango, ADR 0176). Este paquete no lleva una copia. Lo
 * que un esquema llano no revisa de la declaración (nombres repetidos, un mínimo sobre el
 * máximo) se revisa al guardarla.
 *
 * Reglas de los valores:
 * - Un parámetro que no viene toma su valor por defecto. Uno que viene en `null` queda sin
 *   valor aunque tenga uno por defecto: así una página puede quitar un filtro.
 * - Un parámetro obligatorio sin valor, un valor de otro tipo o fuera de su validación cortan
 *   la consulta con un error que nombra el parámetro y el problema, nunca el valor.
 * - Un valor que no se declaró también corta: nadie le agrega a una consulta lo que no pidió.
 * - Una lista vacía es lo mismo que sin valor.
 * - Las fechas relativas se resuelven con el día de hoy en la zona horaria del espacio.
 */
import { type CommonValue, isCommonValue, type JsonValue, toCommonValue } from "@mixto/connectors";
import { AppError, isAppError, type QueryParameter, RANGE_PRESETS } from "@mixto/core";
import {
  assertQueryContext,
  brokenTextAt,
  type QueryContext,
  type TypedValue,
  todayOf,
} from "./context";
import {
  type CalendarContext,
  isCalendarDate,
  type RangePreset,
  rangeLength,
  resolveDatePreset,
  resolveRangePreset,
} from "./dates";

// ── Topes ──────────────────────────────────────────────────────────────────────────────

/** Tope de elementos de una lista, cuando su declaración no fija otro menor. */
export const LIST_MAX_ITEMS = 100;
/** Tope de largo de un texto, cuando su declaración no fija otro menor. */
export const TEXT_MAX_LENGTH = 100_000;
/** Cuántos problemas nombra el error de unos valores que no sirven. */
export const PARAMETER_MAX_PROBLEMS = 20;

// ── Los valores ya revisados ───────────────────────────────────────────────────────────

/**
 * El valor de un parámetro, revisado y en la forma de su tipo común:
 * - `scalar`: un valor (texto, número, sí o no, fecha, opción).
 * - `list`: uno o más valores del mismo tipo. En la consulta van separados por comas.
 * - `range`: dos fechas, las dos incluidas. En la consulta, `{{nombre.from}}` y `{{nombre.to}}`.
 */
export type ResolvedParameter =
  | { readonly kind: "scalar"; readonly value: TypedValue }
  | { readonly kind: "list"; readonly values: readonly TypedValue[] }
  | { readonly kind: "range"; readonly from: string; readonly to: string };

/** Todos los parámetros declarados, cada uno con su valor o `null` si no tiene. */
export type ResolvedParameters = ReadonlyMap<string, ResolvedParameter | null>;

/**
 * Por qué un valor no sirve. Va en `details.problems` del error, junto al nombre del parámetro:
 * - `required`: es obligatorio y no tiene valor.
 * - `unknown_parameter`: no está declarado.
 * - `wrong_type`: no es del tipo declarado, o no tiene su forma (una fecha que no existe).
 * - `invalid_text`: trae un carácter nulo o un texto Unicode roto.
 * - `too_short`, `too_long`: el largo del texto.
 * - `below_min`, `above_max`: el número o la fecha.
 * - `not_integer`: lleva decimales y se declaró entero.
 * - `invalid_range`: el rango termina antes de empezar.
 * - `range_too_long`: el rango tiene más días de los permitidos.
 * - `too_many_items`: la lista se pasa de su tope.
 * - `not_an_option`: no es una de las opciones.
 * - `out_of_calendar`: una fecha relativa cae fuera de los años 0001 a 9999.
 */
export type ParameterProblemCode =
  | "required"
  | "unknown_parameter"
  | "wrong_type"
  | "invalid_text"
  | "too_short"
  | "too_long"
  | "below_min"
  | "above_max"
  | "not_integer"
  | "invalid_range"
  | "range_too_long"
  | "too_many_items"
  | "not_an_option"
  | "out_of_calendar";

export interface ParameterProblem {
  readonly parameter: string;
  readonly problem: ParameterProblemCode;
}

class Invalid {
  constructor(readonly problem: ParameterProblemCode) {}
}

const fail = (problem: ParameterProblemCode): never => {
  throw new Invalid(problem);
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const own = (object: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(object, key) ? object[key] : undefined;

// ── Números ────────────────────────────────────────────────────────────────────────────

/**
 * Un número en la forma de `decimal`, sin ceros de más a la derecha, o null si no es un
 * número. Así `12.5` y `12.50` son el mismo valor y la misma llave de caché. Nunca lanza.
 */
function decimalOf(raw: unknown): string | null {
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  if (typeof raw === "string" && (raw.trim() !== raw || raw === "")) return null;
  try {
    const decimal = toCommonValue("decimal", raw);
    if (decimal === null) return null;
    const trimmed = decimal.includes(".") ? decimal.replace(/\.?0+$/, "") : decimal;
    return trimmed === "-0" ? "0" : trimmed;
  } catch (error) {
    if (isAppError(error)) return null;
    throw error;
  }
}

/** Compara dos números en la forma de `decimal`. */
export function compareDecimals(a: string, b: string): number {
  const negativeA = a.startsWith("-");
  const negativeB = b.startsWith("-");
  if (negativeA !== negativeB) return negativeA ? -1 : 1;
  const [wholeA = "", fractionA = ""] = (negativeA ? a.slice(1) : a).split(".");
  const [wholeB = "", fractionB = ""] = (negativeB ? b.slice(1) : b).split(".");
  let order = 0;
  if (wholeA.length !== wholeB.length) order = wholeA.length < wholeB.length ? -1 : 1;
  else if (wholeA !== wholeB) order = wholeA < wholeB ? -1 : 1;
  else {
    const width = Math.max(fractionA.length, fractionB.length);
    const padA = fractionA.padEnd(width, "0");
    const padB = fractionB.padEnd(width, "0");
    if (padA !== padB) order = padA < padB ? -1 : 1;
  }
  return negativeA ? -order : order;
}

function numberValue(
  raw: unknown,
  rules: { min: number | null; max: number | null; integer: boolean },
): TypedValue {
  const decimal = decimalOf(raw) ?? fail("wrong_type");
  const bound = (limit: number | null) => (limit === null ? null : decimalOf(limit));
  const min = bound(rules.min);
  const max = bound(rules.max);
  if (min !== null && compareDecimals(decimal, min) < 0) fail("below_min");
  if (max !== null && compareDecimals(decimal, max) > 0) fail("above_max");
  if (!rules.integer) return { type: "decimal", value: decimal };
  const [whole = "0", fraction = ""] = decimal.split(".");
  if (/[1-9]/.test(fraction)) fail("not_integer");
  return { type: "integer", value: toCommonValue("integer", whole) };
}

// ── Texto ──────────────────────────────────────────────────────────────────────────────

function textValue(raw: unknown, minLength: number | null, maxLength: number | null): string {
  if (typeof raw !== "string") return fail("wrong_type");
  // Un carácter nulo corta el texto en algunas fuentes, y un texto Unicode roto no se puede
  // mandar tal cual: los dos se rechazan antes de llegar a la fuente.
  if (brokenTextAt(raw) !== -1) fail("invalid_text");
  const max = Math.min(maxLength ?? TEXT_MAX_LENGTH, TEXT_MAX_LENGTH);
  if (raw.length > max) fail("too_long");
  if (minLength !== null && raw.length < minLength) fail("too_short");
  return raw;
}

// ── Fechas ─────────────────────────────────────────────────────────────────────────────

function calendarOf(context: QueryContext): CalendarContext {
  return { today: todayOf(context), weekStart: context.workspace.weekStart };
}

/** Corre una resolución de fecha; una fecha que se sale del calendario es un problema. */
function onCalendar<T>(resolve: () => T): T {
  try {
    return resolve();
  } catch (error) {
    if (isAppError(error) && error.details.reason === "date_out_of_range") {
      return fail("out_of_calendar");
    }
    throw error;
  }
}

function dateValue(raw: unknown, calendar: () => CalendarContext): string {
  if (typeof raw === "string") return isCalendarDate(raw) ? raw : fail("wrong_type");
  if (!isPlainObject(raw)) return fail("wrong_type");
  const kind = own(raw, "kind");
  if (kind === "fixed" && Object.keys(raw).length === 2) {
    const value = own(raw, "value");
    return isCalendarDate(value) ? value : fail("wrong_type");
  }
  const preset = own(raw, "preset");
  if (kind === "relative" && Object.keys(raw).length === 2) {
    if (preset === "today" || preset === "yesterday") {
      return onCalendar(() => resolveDatePreset(preset, calendar()));
    }
  }
  return fail("wrong_type");
}

function isRangePreset(value: unknown): value is RangePreset {
  return (RANGE_PRESETS as readonly unknown[]).includes(value);
}

/** Tope de días de "los últimos N días": cien años. */
const MAX_LAST_DAYS = 36_600;

function rangeValue(raw: unknown, calendar: () => CalendarContext): { from: string; to: string } {
  if (!isPlainObject(raw)) return fail("wrong_type");
  const keys = Object.keys(raw).sort().join(",");
  const kind = own(raw, "kind");
  if (kind === "fixed" && keys === "from,kind,to") {
    const from = own(raw, "from");
    const to = own(raw, "to");
    if (!isCalendarDate(from) || !isCalendarDate(to)) return fail("wrong_type");
    if (from > to) fail("invalid_range");
    return { from, to };
  }
  if (kind === "relative" && keys === "days,kind,preset,previous") {
    const preset = own(raw, "preset");
    const days = own(raw, "days");
    const previous = own(raw, "previous");
    if (!isRangePreset(preset) || typeof previous !== "boolean") return fail("wrong_type");
    let lastDays: number | null = null;
    if (preset === "last_days") {
      if (typeof days !== "number" || !Number.isSafeInteger(days)) return fail("wrong_type");
      if (days < 1 || days > MAX_LAST_DAYS) return fail("wrong_type");
      lastDays = days;
    } else if (days !== null) {
      return fail("wrong_type");
    }
    return onCalendar(() => resolveRangePreset({ preset, days: lastDays, previous }, calendar()));
  }
  return fail("wrong_type");
}

// ── Un parámetro ───────────────────────────────────────────────────────────────────────

function resolveOne(
  declaration: QueryParameter,
  raw: unknown,
  calendar: () => CalendarContext,
): ResolvedParameter | null {
  if (raw === null) return null;
  const scalar = (value: TypedValue): ResolvedParameter => ({ kind: "scalar", value });
  switch (declaration.type) {
    case "text": {
      const { minLength, maxLength } = declaration.validation;
      return scalar({ type: "text", value: textValue(raw, minLength, maxLength) });
    }
    case "number":
      return scalar(numberValue(raw, declaration.validation));
    case "boolean":
      return typeof raw === "boolean"
        ? scalar({ type: "boolean", value: raw })
        : fail("wrong_type");
    case "date": {
      const value = dateValue(raw, calendar);
      const { min, max } = declaration.validation;
      if (min !== null && value < min) fail("below_min");
      if (max !== null && value > max) fail("above_max");
      return scalar({ type: "date", value });
    }
    case "date_range": {
      const range = rangeValue(raw, calendar);
      const { maxDays } = declaration.validation;
      if (maxDays !== null && rangeLength(range) > maxDays) fail("range_too_long");
      return { kind: "range", ...range };
    }
    case "list": {
      if (!Array.isArray(raw)) return fail("wrong_type");
      if (raw.length === 0) return null;
      const max = Math.min(declaration.validation.maxItems ?? LIST_MAX_ITEMS, LIST_MAX_ITEMS);
      if (raw.length > max) fail("too_many_items");
      const values = raw.map(
        (item: unknown): TypedValue =>
          declaration.itemType === "number"
            ? numberValue(item, { min: null, max: null, integer: false })
            : { type: "text", value: textValue(item, null, null) },
      );
      return { kind: "list", values };
    }
    case "choice": {
      if (typeof raw !== "string") return fail("wrong_type");
      if (!declaration.options.some((option) => option.value === raw)) fail("not_an_option");
      return scalar({ type: "text", value: raw });
    }
  }
}

/** El valor por defecto escrito como lo mandaría quien pregunta. */
function defaultInput(declaration: QueryParameter): unknown {
  return declaration.default;
}

// ── Todos ──────────────────────────────────────────────────────────────────────────────

/**
 * Revisa los valores que llegan para una consulta y los deja listos. `input` es lo que mandó
 * quien pregunta: un objeto con un valor por nombre, o nada.
 *
 * Lanza `validation_failed` (motivo `invalid_parameters`) con todos los problemas juntos, cada
 * uno con el nombre del parámetro. El error nunca trae un valor.
 */
export function resolveParameters(
  declarations: readonly QueryParameter[],
  input: unknown,
  context: QueryContext,
): ResolvedParameters {
  if (input !== undefined && input !== null && !isPlainObject(input)) {
    throw new AppError(
      "validation_failed",
      "Parameters must be an object with one value per name",
      {
        details: { reason: "invalid_parameters", problems: [] },
      },
    );
  }
  const given: Record<string, unknown> = input ?? {};
  let calendar: CalendarContext | undefined;
  const calendarOnce = (): CalendarContext => {
    if (calendar === undefined) {
      assertQueryContext(context);
      calendar = calendarOf(context);
    }
    return calendar;
  };

  const problems: ParameterProblem[] = [];
  const values = new Map<string, ResolvedParameter | null>();
  const declared = new Set(declarations.map((declaration) => declaration.name));
  for (const name of Object.keys(given)) {
    if (problems.length >= PARAMETER_MAX_PROBLEMS) break;
    if (!declared.has(name)) problems.push({ parameter: name, problem: "unknown_parameter" });
  }
  for (const declaration of declarations) {
    const raw = Object.hasOwn(given, declaration.name)
      ? given[declaration.name]
      : defaultInput(declaration);
    try {
      const value = resolveOne(declaration, raw === undefined ? null : raw, calendarOnce);
      if (value === null && declaration.required) fail("required");
      values.set(declaration.name, value);
    } catch (error) {
      if (!(error instanceof Invalid)) throw error;
      problems.push({ parameter: declaration.name, problem: error.problem });
    }
  }
  if (problems.length > 0) {
    // Los nombres de lo no declarado vienen de quien pregunta: se nombran recortados, y solo
    // los primeros, para que el error no crezca con lo que mande.
    const shown = problems
      .slice(0, PARAMETER_MAX_PROBLEMS)
      .map((p) => ({ ...p, parameter: p.parameter.slice(0, 64) }));
    const names = shown.map((p) => p.parameter).join(", ");
    throw new AppError("validation_failed", `Invalid parameters: ${names}`, {
      details: { reason: "invalid_parameters", problems: shown },
    });
  }
  return values;
}

/** Comprueba que un valor ya revisado siga en la forma única de su tipo. */
export function assertTypedValue(value: TypedValue): void {
  if (!isCommonValue(value.type, value.value)) {
    throw new AppError("internal", `A ${value.type} parameter is not in its common form`, {
      details: { reason: "invalid_parameter_value" },
    });
  }
}

/**
 * Los valores de los parámetros en una forma estable, para la llave de caché y para la huella
 * que guarda el historial. Los nombres van en orden; dos peticiones con los mismos valores dan
 * lo mismo aunque los manden en otro orden.
 */
export function normalizedParameters(values: ResolvedParameters): JsonValue {
  const out: Record<string, JsonValue> = {};
  const typed = (value: TypedValue): JsonValue => [
    value.type,
    value.value as CommonValue & JsonValue,
  ];
  for (const name of [...values.keys()].sort()) {
    const value = values.get(name) ?? null;
    if (value === null) out[name] = null;
    else if (value.kind === "scalar") out[name] = typed(value.value);
    else if (value.kind === "list") out[name] = value.values.map(typed);
    else out[name] = { from: value.from, to: value.to };
  }
  return out;
}
