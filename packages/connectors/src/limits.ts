/**
 * La revisión de los límites que recibe un conector, que hace el contrato antes de llamarlo
 * (ADR 0106): los de una ejecución (`ExecutionLimits`) y el tope de recursos de un
 * catálogo (`IntrospectRequest.maxResources`).
 *
 * Un límite es un número finito y mayor que 0. Un `NaN`, un infinito, un 0, un negativo o algo
 * que no es un número no es un límite: comparado con cualquier cosa da falso, y un conector que
 * pregunta "¿me pasé?" sigue leyendo sin tope (ADR 0072, revisión). Por eso no llega nunca al
 * conector: `checkConnector` revisa cada pedido con límites y, si alguno no lo es, falla sin
 * llamarlo.
 */
import { AppError } from "@mixto/core";
import type { ExecutionLimits, IntrospectRequest } from "./connector";

/** Los límites de `ExecutionLimits`, en el orden en que se revisan. */
export const EXECUTION_LIMIT_KEYS = [
  "maxRows",
  "maxBatchRows",
  "timeoutMs",
  "maxBytesRead",
] as const;
export type ExecutionLimitKey = (typeof EXECUTION_LIMIT_KEYS)[number];

/** El único que puede faltar: sin él, la fuente no tiene tope de bytes leídos. */
const OPTIONAL_LIMITS: ReadonlySet<ExecutionLimitKey> = new Set(["maxBytesRead"]);

/**
 * Por qué un límite no vale:
 * - `missing`: falta (o falta el objeto `limits` entero).
 * - `not_an_object`: `limits` no es un objeto.
 * - `not_a_number`: no es un número (un texto, `null`, un `bigint`...).
 * - `nan`: es `NaN`.
 * - `infinite`: es infinito, positivo o negativo.
 * - `not_positive`: es 0 o negativo.
 */
export const LIMIT_PROBLEMS = [
  "missing",
  "not_an_object",
  "not_a_number",
  "nan",
  "infinite",
  "not_positive",
] as const;
export type LimitProblem = (typeof LIMIT_PROBLEMS)[number];

export interface LimitIssue {
  /**
   * El límite con problema: uno de `ExecutionLimits`, `limits` si el problema es el objeto entero,
   * o `maxResources` en un pedido de catálogo.
   */
  readonly limit: ExecutionLimitKey | "limits" | "maxResources";
  readonly problem: LimitProblem;
  /** Qué es, en pocas palabras y en inglés, como el resto de los errores. Sin repetir un texto. */
  readonly said: string;
}

export type LimitsResult =
  | { readonly ok: true; readonly limits: ExecutionLimits }
  | { readonly ok: false; readonly issues: readonly LimitIssue[] };

/** Qué es algo que no es un número, sin repetirlo: un texto podría ser largo o traer cualquier cosa. */
function kindOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  switch (typeof value) {
    case "string":
      return "a string";
    case "boolean":
      return "a boolean";
    case "bigint":
      return "a bigint";
    case "function":
      return "a function";
    case "symbol":
      return "a symbol";
    default:
      return "an object";
  }
}

/** El problema de un valor que dice ser un límite, o `null` si es un número finito sobre 0. */
function issueOf(value: unknown): Pick<LimitIssue, "problem" | "said"> | null {
  if (typeof value !== "number") {
    return { problem: "not_a_number", said: `is ${kindOf(value)}, not a number` };
  }
  if (Number.isNaN(value)) return { problem: "nan", said: "is NaN" };
  if (!Number.isFinite(value)) return { problem: "infinite", said: `is ${String(value)}` };
  // `-0 > 0` es falso: el 0 con signo también queda fuera.
  if (!(value > 0)) return { problem: "not_positive", said: `is ${String(value)}` };
  return null;
}

/**
 * Revisa los límites de una ejecución sin lanzar. Si valen, devuelve una copia nueva y congelada
 * con solo los límites del contrato: lo que se revisó es exactamente lo que llega, aunque el
 * objeto de quien llama cambie después o lea distinto la segunda vez.
 */
export function parseExecutionLimits(input: unknown): LimitsResult {
  if (input === undefined || input === null) {
    return { ok: false, issues: [{ limit: "limits", problem: "missing", said: "is missing" }] };
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    return {
      ok: false,
      issues: [{ limit: "limits", problem: "not_an_object", said: `is ${kindOf(input)}` }],
    };
  }
  const issues: LimitIssue[] = [];
  /** El límite, si vale. Si no, anota por qué y no devuelve nada. */
  const take = (key: ExecutionLimitKey): number | undefined => {
    // Cada límite se lee una sola vez: un valor que cambia entre lecturas no se cuela.
    const value: unknown = Reflect.get(input, key);
    if (value === undefined) {
      if (!OPTIONAL_LIMITS.has(key)) {
        issues.push({ limit: key, problem: "missing", said: "is missing" });
      }
      return undefined;
    }
    const issue = issueOf(value);
    if (issue !== null || typeof value !== "number") {
      issues.push({
        limit: key,
        ...(issue ?? { problem: "not_a_number", said: "is not a number" }),
      });
      return undefined;
    }
    return value;
  };
  const maxRows = take("maxRows");
  const maxBatchRows = take("maxBatchRows");
  const timeoutMs = take("timeoutMs");
  const maxBytesRead = take("maxBytesRead");
  // Un obligatorio que falta ya quedó anotado en `take`.
  if (
    issues.length > 0 ||
    maxRows === undefined ||
    maxBatchRows === undefined ||
    timeoutMs === undefined
  ) {
    return { ok: false, issues };
  }
  const limits: ExecutionLimits = Object.freeze({
    maxRows,
    maxBatchRows,
    timeoutMs,
    ...(maxBytesRead === undefined ? {} : { maxBytesRead }),
  });
  return { ok: true, limits };
}

/** Dónde se revisó: para el mensaje y los detalles del error. */
export interface LimitsCheckedAt {
  readonly connector: string;
  readonly method: string;
}

/**
 * El error de unos límites que no valen: nombra cada uno con su problema. Es un error interno:
 * quien llama al conector es la plataforma, que arma los límites, y un límite que no es un número
 * es una falla suya, nunca de la persona que pidió la consulta. No lleva nada de la conexión ni
 * del pedido: solo el conector, el método y el nombre de cada límite.
 */
function limitsError(issues: readonly LimitIssue[], where: LimitsCheckedAt): AppError {
  const said = issues.map((issue) => `${issue.limit} ${issue.said}`).join(", ");
  return new AppError(
    "internal",
    `Invalid limits for "${where.method}" of connector "${where.connector}": ${said}. Every limit must be a finite number above 0`,
    {
      details: {
        reason: "invalid_limits",
        connector: where.connector,
        method: where.method,
        problems: issues.map(({ limit, problem }) => ({ limit, problem })),
      },
    },
  );
}

/** Igual que `parseExecutionLimits`, pero lanza un error que nombra cada límite con su problema. */
export function assertExecutionLimits(input: unknown, where: LimitsCheckedAt): ExecutionLimits {
  const result = parseExecutionLimits(input);
  if (result.ok) return result.limits;
  throw limitsError(result.issues, where);
}

/**
 * El tope de recursos de un pedido de catálogo, con la misma regla: un número finito y mayor que
 * 0. Sin él, o con algo que no es un pedido, falta. Lanza el mismo error que los límites de una
 * ejecución.
 */
export function assertMaxResources(request: unknown, where: LimitsCheckedAt): number {
  const value: unknown =
    request !== null && typeof request === "object"
      ? Reflect.get(request, "maxResources")
      : undefined;
  if (value === undefined) {
    throw limitsError([{ limit: "maxResources", problem: "missing", said: "is missing" }], where);
  }
  const issue = issueOf(value);
  if (issue !== null || typeof value !== "number") {
    const found = issue ?? { problem: "not_a_number", said: "is not a number" };
    throw limitsError([{ limit: "maxResources", ...found }], where);
  }
  return value satisfies IntrospectRequest["maxResources"];
}
