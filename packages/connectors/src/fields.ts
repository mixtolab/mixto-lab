/**
 * Declared fields. A connector brings no screens: it declares a list of fields and from it come the
 * form, the validation and what is stored encrypted. The same list serves for the connection data
 * and for the options of a resource.
 *
 * Five kinds of field: text, secret, integer, yes or no and closed list. A secret is a text that is
 * stored encrypted and that no route returns.
 *
 * Rules on validating:
 * - An empty text counts as absent.
 * - A field with `visibleWhen` only exists when its condition is met: if it is not met, it is not
 *   required and its value is discarded.
 * - A single-line field does not accept line breaks or other control characters. That way a value
 *   never splits a header or an address in two.
 * - A problem names the field and the reason, never the value: the value may be a secret.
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

/** The value of a field. Secrets and closed lists are also text. */
export type FieldValue = string | number | boolean;
export type FieldValues = { readonly [key: string]: FieldValue };

/** Shows the field only when another field, declared before, has one of these values. */
export interface FieldCondition {
  readonly field: string;
  readonly equals: FieldValue | readonly FieldValue[];
}

interface FieldBase {
  /** Stable name of the field: it is the key its value is stored with. */
  readonly key: string;
  readonly label: LocalizedText;
  readonly help?: LocalizedText;
  readonly required: boolean;
  /** The form shows it folded, along with the other advanced fields. */
  readonly advanced?: boolean;
  readonly visibleWhen?: FieldCondition;
}

export interface TextField extends FieldBase {
  readonly kind: "text";
  readonly default?: string;
  readonly maxLength?: number;
  /** Accepts several lines, like a certificate. */
  readonly multiline?: boolean;
  /** An example value the form shows in gray. It is not a text to be translated. */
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
  /** Accepts several lines, like a key or the file of a service account. */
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
   * With this option, the data and the credential travel unencrypted (ADR 0286). Optional: the screen
   * warns of it on choosing it, and it can be chosen all the same. It only holds in the connection
   * data.
   */
  readonly unencrypted?: true;
}

export interface SelectField extends FieldBase {
  readonly kind: "select";
  readonly options: readonly SelectOption[];
  readonly default?: string;
}

export type ConnectorField = TextField | SecretField | IntegerField | BooleanField | SelectField;

/** A field of the options of a resource. Secrets go only in the connection. */
export type ResourceField = Exclude<ConnectorField, SecretField>;

export const MAX_FIELDS = 64;
export const DEFAULT_TEXT_MAX_LENGTH = 1000;
export const DEFAULT_SECRET_MAX_LENGTH = 10_000;
export const MAX_FIELD_LENGTH = 100_000;

// ── The schema of the declaration ───────────────────────────────────────────────────────

const KEY = /^[a-z][a-zA-Z0-9]{0,39}$/;
const fieldValueSchema = z.union([z.string().max(MAX_FIELD_LENGTH), z.number(), z.boolean()]);
const maxLengthSchema = z.number().int().min(1).max(MAX_FIELD_LENGTH).optional();

const base = {
  // A key that already exists in every object (`constructor`, `toString`) would lend itself to
  // confusion.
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

// ── Validating values ────────────────────────────────────────────────────────────────────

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
  /** The key of the field. Empty if what was received is not even an object. */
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

/** Checks a present value against its field. Returns the problem, or null if it is fine. */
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
 * Validates what was received against a list of fields. Returns the values with their default
 * values set and without the fields that do not apply, or the list of problems.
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
    // `problemOf` already checked that it is text, an integer or a boolean.
    if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
      values[field.key] = raw;
    }
  }
  return problems.length > 0
    ? { ok: false, problems }
    : { ok: true, values: Object.freeze(values) };
}

/** Like `parseFieldValues`, but throws an error that names each field with a problem. */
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

// ── Consistency of a list of fields ──────────────────────────────────────────────────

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
 * Problems of a list of fields that the schema, field by field, does not see: repeated keys,
 * conditions pointing to a field that does not exist, impossible default values.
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

/** The keys of the secret fields: what is stored encrypted and never returned. */
export function secretKeysOf(fields: readonly ConnectorField[]): string[] {
  return fields.filter((field) => field.kind === "secret").map((field) => field.key);
}

// ── Types that come out of the declaration ──────────────────────────────────────────────────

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

/**
 * A field always has a value if it is required or brings a default value, and is not conditional.
 */
type AlwaysPresent<F> = F extends { readonly visibleWhen: object }
  ? false
  : F extends { readonly required: true }
    ? true
    : F extends { readonly default: FieldValue }
      ? true
      : false;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * The already validated values of a list of fields, with the type of each. With a list the compiler
 * does not know in detail, it is an object of loose values.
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
