/**
 * Campos declarados. Un conector no trae pantallas: declara una lista de campos y de ella salen
 * el formulario, la validación y qué se guarda cifrado. La misma lista sirve para los datos de
 * la conexión y para las opciones de un recurso.
 *
 * Cinco clases de campo: texto, secreto, entero, sí o no y lista cerrada. Un secreto es un
 * texto que se guarda cifrado y que ninguna ruta devuelve.
 *
 * Reglas al validar:
 * - Un texto vacío cuenta como ausente.
 * - Un campo con `visibleWhen` solo existe cuando se cumple su condición: si no se cumple, no
 *   es obligatorio y su valor se descarta.
 * - Un campo de una línea no acepta saltos de línea ni otros caracteres de control. Así un
 *   valor nunca parte en dos una cabecera o una dirección.
 * - Un problema nombra el campo y el motivo, nunca el valor: el valor puede ser un secreto.
 *
 * An address field also declares its form (`format`), and `assertTypedValues` checks it on what a
 * person types. What was already stored is read without that check (ADR 0295).
 */
import { AppError } from "@mixto/core";
import { z } from "zod";
import { ADDRESS_FORMATS, type AddressFormat, fitsAddressFormat } from "./address-format";
import { hasControlCharacters, type LocalizedText, localizedTextSchema } from "./text";

export const FIELD_KINDS = ["text", "secret", "integer", "boolean", "select"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

/** El valor de un campo. Los secretos y las listas cerradas también son texto. */
export type FieldValue = string | number | boolean;
export type FieldValues = { readonly [key: string]: FieldValue };

/** Muestra el campo solo cuando otro campo, declarado antes, tiene uno de estos valores. */
export interface FieldCondition {
  readonly field: string;
  readonly equals: FieldValue | readonly FieldValue[];
}

interface FieldBase {
  /** Nombre estable del campo: es la clave con que se guarda su valor. */
  readonly key: string;
  readonly label: LocalizedText;
  readonly help?: LocalizedText;
  readonly required: boolean;
  /** El formulario lo muestra plegado, junto a los demás campos avanzados. */
  readonly advanced?: boolean;
  readonly visibleWhen?: FieldCondition;
}

export interface TextField extends FieldBase {
  readonly kind: "text";
  readonly default?: string;
  readonly maxLength?: number;
  /** Acepta varias líneas, como un certificado. */
  readonly multiline?: boolean;
  /** Un valor de ejemplo que el formulario muestra en gris. No es un texto que se traduzca. */
  readonly example?: string;
  /**
   * The field is an address, and this is the form it accepts (ADR 0295). Declare it in every address
   * field of the connection: whatever does not have that form is rejected when a person types it.
   */
  readonly format?: AddressFormat;
}

export interface SecretField extends FieldBase {
  readonly kind: "secret";
  readonly maxLength?: number;
  /** Acepta varias líneas, como una llave o el archivo de una cuenta de servicio. */
  readonly multiline?: boolean;
}

export interface IntegerField extends FieldBase {
  readonly kind: "integer";
  readonly default?: number;
  readonly min?: number;
  readonly max?: number;
}

export interface BooleanField extends FieldBase {
  readonly kind: "boolean";
  readonly default?: boolean;
}

export interface SelectOption {
  readonly value: string;
  readonly label: LocalizedText;
  /**
   * Con esta opción, los datos y la credencial viajan sin cifrar (ADR 0286). Opcional: la pantalla lo
   * advierte al elegirla, y se puede elegir igual. Solo vale en los datos de la conexión.
   */
  readonly unencrypted?: true;
}

export interface SelectField extends FieldBase {
  readonly kind: "select";
  readonly options: readonly SelectOption[];
  readonly default?: string;
}

export type ConnectorField = TextField | SecretField | IntegerField | BooleanField | SelectField;

/** Un campo de las opciones de un recurso. Los secretos van solo en la conexión. */
export type ResourceField = Exclude<ConnectorField, SecretField>;

export const MAX_FIELDS = 64;
export const DEFAULT_TEXT_MAX_LENGTH = 1000;
export const DEFAULT_SECRET_MAX_LENGTH = 10_000;
export const MAX_FIELD_LENGTH = 100_000;

// ── El esquema de la declaración ───────────────────────────────────────────────────────

const KEY = /^[a-z][a-zA-Z0-9]{0,39}$/;
const fieldValueSchema = z.union([z.string().max(MAX_FIELD_LENGTH), z.number(), z.boolean()]);
const maxLengthSchema = z.number().int().min(1).max(MAX_FIELD_LENGTH).optional();

const base = {
  // Una clave que ya existe en todo objeto (`constructor`, `toString`) se prestaría a confusión.
  key: z
    .string()
    .regex(KEY)
    .refine((key) => !(key in Object.prototype), { error: "is a reserved name" }),
  label: localizedTextSchema,
  help: localizedTextSchema.optional(),
  required: z.boolean(),
  advanced: z.boolean().optional(),
  visibleWhen: z
    .strictObject({
      field: z.string().regex(KEY),
      equals: z.union([fieldValueSchema, z.array(fieldValueSchema).min(1).max(20)]),
    })
    .optional(),
};

export const fieldSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base,
    kind: z.literal("text"),
    default: z.string().min(1).max(MAX_FIELD_LENGTH).optional(),
    maxLength: maxLengthSchema,
    multiline: z.boolean().optional(),
    example: z.string().min(1).max(200).optional(),
    format: z.enum(ADDRESS_FORMATS).optional(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal("secret"),
    maxLength: maxLengthSchema,
    multiline: z.boolean().optional(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal("integer"),
    default: z.int().optional(),
    min: z.int().optional(),
    max: z.int().optional(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal("boolean"),
    default: z.boolean().optional(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal("select"),
    options: z
      .array(
        z.strictObject({
          value: z.string().min(1).max(100),
          label: localizedTextSchema,
          unencrypted: z.literal(true).optional(),
        }),
      )
      .min(1)
      .max(100),
    default: z.string().optional(),
  }),
]);

export const fieldListSchema = z.array(fieldSchema).max(MAX_FIELDS);

// ── Validar valores ────────────────────────────────────────────────────────────────────

export const FIELD_PROBLEMS = [
  "required",
  "invalid_type",
  "invalid_characters",
  "too_long",
  "too_small",
  "too_large",
  "not_an_option",
  "unknown_field",
  "not_a_server",
  "not_a_server_list",
  "not_a_web_address",
  "address_required",
] as const;

export type FieldProblemCode = (typeof FIELD_PROBLEMS)[number];

export interface FieldProblem {
  /** La clave del campo. Vacía si lo recibido ni siquiera es un objeto. */
  readonly field: string;
  readonly problem: FieldProblemCode;
}

export type FieldParseResult =
  | { readonly ok: true; readonly values: FieldValues }
  | { readonly ok: false; readonly problems: readonly FieldProblem[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function matches(condition: FieldCondition, values: Record<string, FieldValue>): boolean {
  if (!Object.hasOwn(values, condition.field)) return false;
  const actual = values[condition.field];
  const expected: readonly FieldValue[] =
    typeof condition.equals === "object" ? condition.equals : [condition.equals];
  return expected.some((value) => value === actual);
}

function defaultOf(field: ConnectorField): FieldValue | undefined {
  return field.kind === "secret" ? undefined : field.default;
}

/** Revisa un valor presente contra su campo. Devuelve el problema, o null si está bien. */
function problemOf(field: ConnectorField, raw: unknown): FieldProblemCode | null {
  switch (field.kind) {
    case "text":
    case "secret": {
      if (typeof raw !== "string") return "invalid_type";
      const limit =
        field.maxLength ??
        (field.kind === "secret" ? DEFAULT_SECRET_MAX_LENGTH : DEFAULT_TEXT_MAX_LENGTH);
      if (raw.length > limit) return "too_long";
      return hasControlCharacters(raw, field.multiline === true) ? "invalid_characters" : null;
    }
    case "integer":
      if (typeof raw !== "number" || !Number.isSafeInteger(raw)) return "invalid_type";
      if (field.min !== undefined && raw < field.min) return "too_small";
      if (field.max !== undefined && raw > field.max) return "too_large";
      return null;
    case "boolean":
      return typeof raw === "boolean" ? null : "invalid_type";
    case "select":
      if (typeof raw !== "string") return "invalid_type";
      return field.options.some((option) => option.value === raw) ? null : "not_an_option";
  }
}

/**
 * Valida lo recibido contra una lista de campos. Devuelve los valores con sus valores por
 * defecto puestos y sin los campos que no aplican, o la lista de problemas.
 */
export function parseFieldValues(
  fields: readonly ConnectorField[],
  input: unknown,
): FieldParseResult {
  if (!isRecord(input)) return { ok: false, problems: [{ field: "", problem: "invalid_type" }] };
  const problems: FieldProblem[] = [];
  const known = new Set(fields.map((field) => field.key));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) problems.push({ field: key, problem: "unknown_field" });
  }
  const values: Record<string, FieldValue> = {};
  for (const field of fields) {
    if (field.visibleWhen && !matches(field.visibleWhen, values)) continue;
    const raw: unknown = Object.hasOwn(input, field.key) ? input[field.key] : undefined;
    if (raw === undefined || raw === null || raw === "") {
      const fallback = defaultOf(field);
      if (fallback !== undefined) values[field.key] = fallback;
      else if (field.required) problems.push({ field: field.key, problem: "required" });
      continue;
    }
    const problem = problemOf(field, raw);
    if (problem !== null) {
      problems.push({ field: field.key, problem });
      continue;
    }
    // `problemOf` ya comprobó que es texto, número entero o booleano.
    if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
      values[field.key] = raw;
    }
  }
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, values: Object.freeze(values) };
}

/** Igual que `parseFieldValues`, pero lanza un error que nombra cada campo con problema. */
export function assertFieldValues(fields: readonly ConnectorField[], input: unknown): FieldValues {
  const result = parseFieldValues(fields, input);
  if (result.ok) return result.values;
  throw invalidFields(result.problems);
}

function invalidFields(problems: readonly FieldProblem[]): AppError {
  return new AppError("validation_failed", "Some fields are missing or invalid", {
    details: { reason: "invalid_fields", problems },
  });
}

// ── The form of an address ─────────────────────────────────────────────────────────────

const FORMAT_PROBLEM: Readonly<Record<AddressFormat, FieldProblemCode>> = {
  server: "not_a_server",
  servers: "not_a_server_list",
  web_address: "not_a_web_address",
};

/** The address fields whose value does not have the form they declare. */
export function misshapenAddresses(
  fields: readonly ConnectorField[],
  values: FieldValues,
): { readonly field: string; readonly value: string; readonly problem: FieldProblemCode }[] {
  return fields.flatMap((field) => {
    if (field.kind !== "text" || field.format === undefined) return [];
    const value = Object.hasOwn(values, field.key) ? values[field.key] : undefined;
    if (typeof value !== "string" || fitsAddressFormat(field.format, value)) return [];
    return [{ field: field.key, value, problem: FORMAT_PROBLEM[field.format] }];
  });
}

/**
 * Like `assertFieldValues`, for what a person types: an address also has to have the form its field
 * declares. `stored` is what the connection already had. A value equal to the stored one was not
 * typed now, so it passes. A stored address without the form is not shown to anyone, so whoever
 * leaves it out does not know it is there: instead of losing it, the field asks for it again.
 */
export function assertTypedValues(
  fields: readonly ConnectorField[],
  input: Readonly<Record<string, unknown>>,
  stored: FieldValues = {},
): FieldValues {
  const isMissing = (key: string) => !Object.hasOwn(input, key) || (input[key] ?? "") === "";
  const untold = misshapenAddresses(fields, stored).filter(({ field }) => isMissing(field));
  const values = assertFieldValues(fields, {
    ...input,
    ...Object.fromEntries(untold.map(({ field, value }) => [field, value])),
  });
  const asked = new Set(untold.map(({ field }) => field));
  const problems = misshapenAddresses(fields, values)
    .filter(({ field, value }) => asked.has(field) || value !== stored[field])
    .map(
      ({ field, problem }): FieldProblem => ({
        field,
        problem: asked.has(field) ? "address_required" : problem,
      }),
    );
  if (problems.length > 0) throw invalidFields(problems);
  return values;
}

// ── Coherencia de una lista de campos ──────────────────────────────────────────────────

function conditionProblem(
  field: ConnectorField,
  earlier: ReadonlyMap<string, ConnectorField>,
): string | null {
  const condition = field.visibleWhen;
  if (!condition) return null;
  const target = earlier.get(condition.field);
  if (!target)
    return `"${field.key}" depends on "${condition.field}", which is not declared before it`;
  if (target.kind === "secret") return `"${field.key}" cannot depend on a secret field`;
  const expected: readonly FieldValue[] =
    typeof condition.equals === "object" ? condition.equals : [condition.equals];
  const possible = expected.every((value) => problemOf(target, value) === null);
  return possible ? null : `"${field.key}" depends on a value that "${target.key}" can never have`;
}

/**
 * Problemas de una lista de campos que el esquema, campo por campo, no ve: claves repetidas,
 * condiciones que apuntan a un campo que no existe, valores por defecto imposibles.
 */
export function fieldListProblems(fields: readonly ConnectorField[]): string[] {
  const problems: string[] = [];
  const earlier = new Map<string, ConnectorField>();
  for (const field of fields) {
    if (earlier.has(field.key)) problems.push(`field "${field.key}" is declared twice`);
    const condition = conditionProblem(field, earlier);
    if (condition) problems.push(condition);
    if (field.kind === "integer" && field.min !== undefined && field.max !== undefined) {
      if (field.min > field.max) problems.push(`"${field.key}" has min greater than max`);
    }
    if (field.kind === "select") {
      const values = field.options.map((option) => option.value);
      if (new Set(values).size !== values.length) {
        problems.push(`"${field.key}" repeats an option`);
      }
    }
    const fallback = defaultOf(field);
    if (fallback !== undefined && problemOf(field, fallback) !== null) {
      problems.push(`"${field.key}" has a default that its own rules reject`);
    }
    if (field.kind === "text" && field.format !== undefined) {
      if (field.multiline) problems.push(`"${field.key}" is an address and accepts several lines`);
      for (const [what, value] of [
        ["a default", field.default],
        ["an example", field.example],
      ]) {
        if (value === undefined || fitsAddressFormat(field.format, value)) continue;
        problems.push(`"${field.key}" has ${what} without the form it declares`);
      }
    }
    earlier.set(field.key, field);
  }
  return problems;
}

/** Las claves de los campos secretos: lo que se guarda cifrado y nunca se devuelve. */
export function secretKeysOf(fields: readonly ConnectorField[]): string[] {
  return fields.filter((field) => field.kind === "secret").map((field) => field.key);
}

// ── Tipos que salen de la declaración ──────────────────────────────────────────────────

type ValueOfField<F> = F extends { readonly kind: "integer" }
  ? number
  : F extends { readonly kind: "boolean" }
    ? boolean
    : F extends {
          readonly kind: "select";
          readonly options: readonly { readonly value: infer V }[];
        }
      ? V
      : string;

/** Un campo tiene valor siempre si es obligatorio o trae valor por defecto, y no es condicional. */
type AlwaysPresent<F> = F extends { readonly visibleWhen: object }
  ? false
  : F extends { readonly required: true }
    ? true
    : F extends { readonly default: FieldValue }
      ? true
      : false;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * Los valores ya validados de una lista de campos, con el tipo de cada uno. Con una lista que
 * el compilador no conoce al detalle, es un objeto de valores sueltos.
 */
export type FieldValuesOf<Fs extends readonly ConnectorField[]> = string extends Fs[number]["key"]
  ? FieldValues
  : Simplify<
      {
        readonly [F in Fs[number] as AlwaysPresent<F> extends true
          ? F["key"]
          : never]: ValueOfField<F>;
      } & {
        readonly [F in Fs[number] as AlwaysPresent<F> extends true
          ? never
          : F["key"]]?: ValueOfField<F>;
      }
    >;
