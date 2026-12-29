/**
 * El formulario de una conexión, armado solo con lo que declara el manifiesto del conector. Aquí
 * no hay una línea sobre un conector en particular: los campos, sus textos, qué es secreto y
 * cuándo aparece cada uno salen de la declaración.
 *
 * Es lógica pura, sin pantalla, para que corra igual en el servidor y en el navegador y se
 * pruebe sin ninguno de los dos. No importa nada de tiempo de ejecución de `@mixto/connectors`
 * (solo tipos): la pantalla del navegador no se lleva el contrato entero.
 */
import type { TestReport, TestStep, TestStepResult } from "@mixto/connectors";
import { type SourceHelp, sourceHelpSchema } from "./source-help";

export type FormFieldKind = "text" | "secret" | "integer" | "boolean" | "select";
export type FormValue = string | number | boolean;

/** Un campo ya en el idioma de la persona. Todo lo que trae se puede enviar al navegador. */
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
  /** `unencrypted`: con esa opción, los datos y la credencial viajan sin cifrar. */
  options: { value: string; label: string; unencrypted?: true }[];
}

export interface FormDefinition {
  connectorId: string;
  name: string;
  description?: string;
  /** El dibujo SVG del conector, como texto. Solo se muestra como imagen. */
  icon?: string;
  fields: FormField[];
}

/** Lo que escribe la persona. Los enteros y los secretos viajan como texto hasta enviarse. */
export type FormValues = Record<string, string | boolean>;

const sameValue = (a: unknown, b: unknown): boolean => String(a) === String(b);

/**
 * El valor que el servidor le daría a un campo con lo que hay escrito: un texto sin espacios en
 * los bordes, un entero como número, y un campo vacío con su valor por defecto. Sin valor ni
 * valor por defecto, nada.
 */
function effectiveValue(
  field: FormField,
  raw: string | boolean | undefined,
  withDefault = true,
): FormValue | undefined {
  const fallback = withDefault ? field.default : undefined;
  if (field.kind === "boolean") return raw === true;
  if (typeof raw !== "string") return fallback;
  // Un secreto se toma tal cual lo escribió la persona; el resto, sin espacios en los bordes.
  const text = field.kind === "secret" || field.multiline ? raw : raw.trim();
  if (text.trim() === "") return fallback;
  if (field.kind !== "integer") return text;
  const number = Number(text);
  return Number.isFinite(number) ? number : text;
}

/**
 * Recorre los campos en orden y decide cuáles aplican, igual que el servidor al validar
 * (`parseFieldValues`): la condición de un campo se mira contra los valores de los campos que
 * sí aplican, así que un campo oculto no deja a la vista a los que dependen de él, y uno vacío
 * cuenta con su valor por defecto.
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

/** Los campos que se muestran con los valores de hoy, en el orden del conector. */
export function visibleFields(fields: readonly FormField[], values: FormValues): FormField[] {
  return applicable(fields, values).map((entry) => entry.field);
}

/** Los campos visibles, separados en los de siempre y los avanzados (plegados). */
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
 * Los valores con que parte el formulario: los guardados si los hay, si no los valores por
 * defecto. Un secreto parte siempre vacío: ninguna ruta devuelve uno.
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
 * Lo que se envía al servidor: los campos visibles y con valor. Un texto vacío cuenta como
 * ausente; un entero se manda como número (si no es un número, se manda tal cual y el servidor
 * lo marca). Un campo que la condición oculta no se manda.
 */
export function toConfig(
  fields: readonly FormField[],
  values: FormValues,
  options: { secrets: boolean } = { secrets: true },
): Record<string, FormValue> {
  const config: Record<string, FormValue> = {};
  for (const { field } of applicable(fields, values)) {
    if (field.kind === "secret" && !options.secrets) continue;
    // Lo vacío no se manda: el servidor le pone su valor por defecto.
    const written = effectiveValue(field, values[field.key], false);
    if (written !== undefined) config[field.key] = written;
  }
  return config;
}

/**
 * Los datos legibles como los guardaría el servidor: sin los secretos, y con el valor por
 * defecto en lo que quedó vacío. Sirve para saber si algo cambió de verdad: vaciar un campo
 * que vuelve a su valor por defecto no es un cambio.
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
 * Los secretos guardados que hay que escribir de nuevo. Si cambia un dato legible, el servidor
 * no reutiliza ningún secreto guardado (ADR 0024): cada uno se escribe otra vez o, si es
 * optativo, se borra. Si los datos legibles quedan iguales, no hay que escribir ninguno. Si lo
 * guardado no se pudo leer entero (`unreadable`), hay que escribirlos todos, cambie algo o no.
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

// ── Problemas que devuelve el servidor ─────────────────────────────────────────────────

export type FieldProblem = { field: string; problem: string };

/** Lo que la pantalla sabe decirle a la persona de una respuesta que no salió bien. */
export type ApiProblem =
  | { kind: "secrets_required"; fields: string[] }
  | { kind: "newer_version" }
  /** El conector de la conexión no sabe listar sus recursos. */
  | { kind: "no_catalog" }
  | { kind: "fields"; problems: FieldProblem[] }
  /**
   * Falló la fuente de datos (código 424). `errorClass` es una de las siete clases, y `help`, qué
   * hacer, si el conector lo dice.
   */
  | { kind: "source"; errorClass: string; help?: SourceHelp }
  | { kind: "name_taken" }
  /** Una tabla de la conexión se está cargando: se espera a que termine. */
  | { kind: "loading" }
  /** No se puede eliminar: la usan datasets. `datasets` es cuántos, o `null` si no se contó. */
  | { kind: "in_use"; datasets: number | null }
  /** El límite de pruebas de conexión (ADR 0125). `retryAfterSeconds`: cuándo vuelve a caber. */
  | { kind: "rate_limited"; retryAfterSeconds: number }
  /** El mismo límite, al guardar: se cambió demasiadas veces el destino o la clave (ADR 0244). */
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

/** Traduce el cuerpo de error de la API (`{ error: { code, details } }`) a algo que se muestra. */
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
      return details.reason === "in_use"
        ? {
            kind: "in_use",
            datasets: typeof details.datasets === "number" ? details.datasets : null,
          }
        : { kind: "name_taken" };
    case "rate_limited":
      // Sin el plazo no se puede decir cuánto esperar: se muestra el aviso general.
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

/** Minutos que se le dicen a la persona: hacia arriba, y al menos uno. */
export function minutesToWait(retryAfterSeconds: number): number {
  return Math.max(1, Math.ceil(retryAfterSeconds / 60));
}

/** La clave de `forms.errors` que corresponde al motivo de un campo. */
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

/** Los errores por campo (`clave → clave de idioma`) de una lista de problemas. */
export function errorsByField(problems: readonly FieldProblem[]): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const { field, problem } of problems) {
    if (!Object.hasOwn(errors, field)) errors[field] = fieldErrorKey(problem);
  }
  return errors;
}

// ── El diagnóstico por pasos ───────────────────────────────────────────────────────────

/** ¿Lo elegido en este campo deja la conexión sin cifrar? */
export function leavesUnencrypted(field: FormField, values: FormValues): boolean {
  const raw = Object.hasOwn(values, field.key) ? values[field.key] : undefined;
  const chosen = effectiveValue(field, raw);
  return field.options.some((option) => option.unencrypted === true && option.value === chosen);
}

/**
 * El diagnóstico como lo entrega la aplicación. `queriesRefused`: la prueba pasó, pero el conector no
 * va a consultar con esa credencial. Lo decide el servidor, que conoce el manifiesto.
 */
export type ConnectionTestReport = TestReport & { readonly queriesRefused?: true };

/** Una línea del diagnóstico, lista para mostrar. */
export interface StepView {
  step: TestStep;
  status: TestStepResult["status"];
  errorClass?: string;
  /** El mensaje de la fuente: para quien administra la conexión. */
  sourceMessage?: string;
  /** Qué hacer ante el error. Reemplaza al texto general de su clase. */
  help?: SourceHelp;
}

/**
 * Los pasos de un diagnóstico, en el orden en que se hicieron. Después de un paso que falló, los
 * que el conector no informó no se inventan: la pantalla muestra lo que hay.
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
 * ¿Es un diagnóstico entero? Lo que llega por la red no se da por bueno sin mirarlo: la pantalla
 * elige textos y estilos con el estado de cada paso y con si la credencial puede escribir.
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
