/**
 * The form of a connection, built only with what the connector manifest declares. There is not a
 * line here about any particular connector: the fields, their texts, what is secret and when each
 * one appears come from the declaration.
 *
 * It is pure logic, without a screen, so that it runs the same on the server and in the browser and
 * is tested without either. It imports nothing at runtime from `@mixto/connectors` (only types):
 * the browser screen does not take the whole contract.
 */
import type { TestReport, TestStep, TestStepResult } from "@mixto/connectors";
import { type SourceHelp, sourceHelpSchema } from "./source-help";

export type FormFieldKind = "text" | "secret" | "integer" | "boolean" | "select";
export type FormValue = string | number | boolean;

/** A field already in the person's language. Everything it brings can be sent to the browser. */
export interface FormField {
  key: string;
  kind: FormFieldKind;
  label: string;
  help?: string;
  required: boolean;
  advanced: boolean;
  visibleWhen?: { field: string; equals: FormValue[] };
  multiline: boolean;
  example?: string;
  maxLength?: number;
  min?: number;
  max?: number;
  default?: FormValue;
  /** `unencrypted`: with that option, the data and the credential travel unencrypted. */
  options: { value: string; label: string; unencrypted?: true }[];
}

export interface FormDefinition {
  connectorId: string;
  name: string;
  description?: string;
  /** The connector's SVG drawing, as text. It is only shown as an image. */
  icon?: string;
  fields: FormField[];
}

/** What the person types. Integers and secrets travel as text until sent. */
export type FormValues = Record<string, string | boolean>;

const sameValue = (a: unknown, b: unknown): boolean => String(a) === String(b);

/**
 * The value the server would give a field with what is typed: a text without spaces at the edges,
 * an integer as a number, and an empty field with its default value. Without value or default
 * value, nothing.
 */
function effectiveValue(
  field: FormField,
  raw: string | boolean | undefined,
  withDefault = true,
): FormValue | undefined {
  const fallback = withDefault ? field.default : undefined;
  if (field.kind === "boolean") return raw === true;
  if (typeof raw !== "string") return fallback;
  // A secret is taken just as the person typed it; the rest, without spaces at the edges.
  const text = field.kind === "secret" || field.multiline ? raw : raw.trim();
  if (text.trim() === "") return fallback;
  if (field.kind !== "integer") return text;
  const number = Number(text);
  return Number.isFinite(number) ? number : text;
}

/**
 * Goes through the fields in order and decides which apply, the same as the server on validating
 * (`parseFieldValues`): a field's condition is checked against the values of the fields that do
 * apply, so a hidden field does not leave in view those that depend on it, and an empty one counts
 * with its default value.
 */
function applicable(
  fields: readonly FormField[],
  values: FormValues,
): { field: FormField; value: FormValue | undefined }[] {
  const effective: Record<string, FormValue> = {};
  const out: { field: FormField; value: FormValue | undefined }[] = [];
  for (const field of fields) {
    const condition = field.visibleWhen;
    if (condition) {
      const present = Object.hasOwn(effective, condition.field);
      const actual = effective[condition.field];
      if (!present || !condition.equals.some((expected) => sameValue(expected, actual))) continue;
    }
    const raw = Object.hasOwn(values, field.key) ? values[field.key] : undefined;
    const value = effectiveValue(field, raw);
    if (value !== undefined) effective[field.key] = value;
    out.push({ field, value });
  }
  return out;
}

/** The fields shown with today's values, in the connector's order. */
export function visibleFields(fields: readonly FormField[], values: FormValues): FormField[] {
  return applicable(fields, values).map((entry) => entry.field);
}

/** The visible fields, split into the usual ones and the advanced (folded) ones. */
export function groupFields(
  fields: readonly FormField[],
  values: FormValues,
): { main: FormField[]; advanced: FormField[] } {
  const visible = visibleFields(fields, values);
  return {
    main: visible.filter((field) => !field.advanced),
    advanced: visible.filter((field) => field.advanced),
  };
}

/**
 * The values the form starts with: the saved ones if any, otherwise the default values. A secret
 * always starts empty: no route returns one.
 */
export function initialValues(
  fields: readonly FormField[],
  saved: Readonly<Record<string, FormValue>> = {},
): FormValues {
  const values: FormValues = {};
  for (const field of fields) {
    if (field.kind === "secret") {
      values[field.key] = "";
      continue;
    }
    const own = Object.hasOwn(saved, field.key) ? saved[field.key] : undefined;
    const given = own ?? field.default;
    if (field.kind === "boolean") values[field.key] = given === true;
    else values[field.key] = given === undefined ? "" : String(given);
  }
  return values;
}

/**
 * What is sent to the server: the visible fields with a value. An empty text counts as absent; an
 * integer is sent as a number (if it is not a number, it is sent as is and the server marks it). A
 * field the condition hides is not sent.
 */
export function toConfig(
  fields: readonly FormField[],
  values: FormValues,
  options: { secrets: boolean } = { secrets: true },
): Record<string, FormValue> {
  const config: Record<string, FormValue> = {};
  for (const { field } of applicable(fields, values)) {
    if (field.kind === "secret" && !options.secrets) continue;
    // The empty is not sent: the server gives it its default value.
    const written = effectiveValue(field, values[field.key], false);
    if (written !== undefined) config[field.key] = written;
  }
  return config;
}

/**
 * The readable data as the server would save it: without the secrets, and with the default value in
 * what was left empty. It serves to know whether something really changed: emptying a field that
 * goes back to its default value is not a change.
 */
export function legibleConfig(
  fields: readonly FormField[],
  values: FormValues,
): Record<string, FormValue> {
  const config: Record<string, FormValue> = {};
  for (const { field, value } of applicable(fields, values)) {
    if (field.kind !== "secret" && value !== undefined) config[field.key] = value;
  }
  return config;
}

function sameConfig(a: Record<string, FormValue>, b: Record<string, FormValue>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (!Object.hasOwn(a, key) || !Object.hasOwn(b, key) || !sameValue(a[key], b[key]))
      return false;
  }
  return true;
}

/**
 * The saved secrets that have to be typed again. If a readable value changes, the server reuses no
 * saved secret (ADR 0024): each one is typed again or, if it is optional, deleted. If the readable
 * data stays the same, none has to be typed. If what is saved could not be read whole
 * (`unreadable`), all have to be typed, whether something changes or not.
 */
export function secretsToRewrite(
  fields: readonly FormField[],
  stored: readonly string[],
  original: FormValues,
  current: FormValues,
  unreadable = false,
): string[] {
  if (stored.length === 0) return [];
  if (!unreadable && sameConfig(legibleConfig(fields, original), legibleConfig(fields, current))) {
    return [];
  }
  const secretKeys = new Set(fields.filter((f) => f.kind === "secret").map((f) => f.key));
  return stored.filter((key) => secretKeys.has(key));
}

// ── Problems the server returns ─────────────────────────────────────────────────

export type FieldProblem = { field: string; problem: string };

/** What the screen knows how to tell the person about a response that did not go well. */
export type ApiProblem =
  | { kind: "secrets_required"; fields: string[] }
  | { kind: "newer_version" }
  /** The connection's connector does not know how to list its resources. */
  | { kind: "no_catalog" }
  | { kind: "fields"; problems: FieldProblem[] }
  /**
   * The data source failed (code 424). `errorClass` is one of the seven classes, and `help`, what
   * to do, if the connector says so.
   */
  | { kind: "source"; errorClass: string; help?: SourceHelp }
  | { kind: "name_taken" }
  /** A table of the connection is loading: one waits for it to finish. */
  | { kind: "loading" }
  | { kind: "in_progress" }
  /** It cannot be deleted: datasets use it. `datasets` is how many, or `null` if not counted. */
  | { kind: "in_use"; datasets: number | null }
  /** The connection test limit (ADR 0125). `retryAfterSeconds`: when it fits again. */
  | { kind: "rate_limited"; retryAfterSeconds: number }
  /**
   * The same limit, on saving: the destination or the password was changed too many times (ADR
   * 0244).
   */
  | { kind: "change_limited"; retryAfterSeconds: number }
  | { kind: "forbidden" }
  | { kind: "not_found" }
  | { kind: "unauthenticated" }
  | { kind: "other" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function problemsOf(value: unknown): FieldProblem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) =>
    isRecord(item) && typeof item.field === "string" && typeof item.problem === "string"
      ? [{ field: item.field, problem: item.problem }]
      : [],
  );
}

/** Translates the API error body (`{ error: { code, details } }`) into something that is shown. */
export function parseApiProblem(body: unknown): ApiProblem {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  if (!error) return { kind: "other" };
  const details = isRecord(error.details) ? error.details : {};
  switch (error.code) {
    case "validation_failed": {
      if (details.reason === "secrets_required") {
        return {
          kind: "secrets_required",
          fields: problemsOf(details.problems).map((p) => p.field),
        };
      }
      if (details.reason === "newer_version") return { kind: "newer_version" };
      if (details.reason === "no_catalog") return { kind: "no_catalog" };
      const problems = problemsOf(details.problems);
      return problems.length > 0 ? { kind: "fields", problems } : { kind: "other" };
    }
    case "source_error": {
      const help = sourceHelpSchema.safeParse(details.help);
      return {
        kind: "source",
        errorClass: typeof details.errorClass === "string" ? details.errorClass : "unavailable",
        ...(help.success ? { help: help.data } : {}),
      };
    }
    case "conflict":
      if (details.reason === "loading") return { kind: "loading" };
      if (details.reason === "in_progress") return { kind: "in_progress" };
      return details.reason === "in_use"
        ? {
            kind: "in_use",
            datasets: typeof details.datasets === "number" ? details.datasets : null,
          }
        : { kind: "name_taken" };
    case "rate_limited":
      // Without the term one cannot say how long to wait: the general notice is shown.
      return typeof details.retryAfterSeconds === "number" && details.retryAfterSeconds > 0
        ? {
            kind: details.reason === "connection_change_limit" ? "change_limited" : "rate_limited",
            retryAfterSeconds: details.retryAfterSeconds,
          }
        : { kind: "other" };
    case "forbidden":
      return { kind: "forbidden" };
    case "not_found":
      return { kind: "not_found" };
    case "unauthenticated":
      return { kind: "unauthenticated" };
    default:
      return { kind: "other" };
  }
}

/** Minutes told to the person: rounded up, and at least one. */
export function minutesToWait(retryAfterSeconds: number): number {
  return Math.max(1, Math.ceil(retryAfterSeconds / 60));
}

/** The `forms.errors` key that corresponds to the reason of a field. */
export function fieldErrorKey(problem: string): string {
  switch (problem) {
    case "required":
      return "required";
    case "too_long":
      return "tooLong";
    case "too_small":
      return "tooSmall";
    case "too_large":
      return "tooLarge";
    case "not_an_option":
      return "notAnOption";
    case "invalid_type":
      return "notANumber";
    case "invalid_characters":
      return "invalidCharacters";
    case "not_a_server":
      return "notAServer";
    case "not_a_server_list":
      return "notAServerList";
    case "not_a_web_address":
      return "notAWebAddress";
    case "address_required":
      return "addressRequired";
    default:
      return "invalid";
  }
}

/** The errors per field (`key → language key`) of a list of problems. */
export function errorsByField(problems: readonly FieldProblem[]): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const { field, problem } of problems) {
    if (!Object.hasOwn(errors, field)) errors[field] = fieldErrorKey(problem);
  }
  return errors;
}

// ── The step-by-step diagnosis ───────────────────────────────────────────────────────────

/** Does what is chosen in this field leave the connection unencrypted? */
export function leavesUnencrypted(field: FormField, values: FormValues): boolean {
  const raw = Object.hasOwn(values, field.key) ? values[field.key] : undefined;
  const chosen = effectiveValue(field, raw);
  return field.options.some((option) => option.unencrypted === true && option.value === chosen);
}

/**
 * The diagnosis as the application delivers it. `queriesRefused`: the test passed, but the connector
 * is not going to query with that credential. The server decides it, which knows the manifest.
 */
export type ConnectionTestReport = TestReport & { readonly queriesRefused?: true };

/** A line of the diagnosis, ready to show. */
export interface StepView {
  step: TestStep;
  status: TestStepResult["status"];
  errorClass?: string;
  /** The source message: for whoever administers the connection. */
  sourceMessage?: string;
  /** What to do about the error. It replaces the general text of its class. */
  help?: SourceHelp;
}

/**
 * The steps of a diagnosis, in the order they were done. After a step that failed, those the
 * connector did not report are not invented: the screen shows what there is.
 */
export function stepViews(report: TestReport): StepView[] {
  return report.steps.map((s) => ({
    step: s.step,
    status: s.status,
    ...(s.error ? { errorClass: s.error.errorClass } : {}),
    ...(s.error?.sourceMessage ? { sourceMessage: s.error.sourceMessage } : {}),
    ...(s.error?.help ? { help: s.error.help } : {}),
  }));
}

const STEP_STATUSES: readonly string[] = ["passed", "failed", "skipped"];
const WRITE_ACCESS: readonly string[] = ["detected", "not_detected", "unknown"];

function isStep(value: unknown): boolean {
  if (!isRecord(value) || typeof value.step !== "string") return false;
  if (typeof value.status !== "string" || !STEP_STATUSES.includes(value.status)) return false;
  if (value.error === undefined) return true;
  const { error } = value;
  if (!isRecord(error) || typeof error.errorClass !== "string") return false;
  if (error.help !== undefined && !sourceHelpSchema.safeParse(error.help).success) return false;
  return error.sourceMessage === undefined || typeof error.sourceMessage === "string";
}

/**
 * Is it a whole diagnosis? What arrives over the network is not taken for granted without looking:
 * the screen chooses texts and styles with the state of each step and with whether the credential
 * can write.
 */
export function isTestReport(value: unknown): value is ConnectionTestReport {
  if (!isRecord(value) || typeof value.ok !== "boolean" || !Array.isArray(value.steps))
    return false;
  if (typeof value.writeAccess !== "string" || !WRITE_ACCESS.includes(value.writeAccess))
    return false;
  if (value.sourceVersion !== undefined && typeof value.sourceVersion !== "string") return false;
  if (value.queriesRefused !== undefined && value.queriesRefused !== true) return false;
  return value.steps.every(isStep);
}
