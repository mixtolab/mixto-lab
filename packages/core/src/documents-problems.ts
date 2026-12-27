/**
 * Problemas de un documento guardado, con la ruta y la razón de cada uno (ADR 0151).
 *
 * `defineDocument` lanza un error al primer rechazo, con los problemas de Zod adentro. Este
 * archivo los traduce a un formato propio, estable y igual para una persona que para un agente:
 *
 *   { "path": "/widgets/0/layout/desktop/w", "reason": "too_large", "params": { "maximum": 12 } }
 *
 * - `path` es un JSON Pointer (RFC 6901) al campo que falla, dentro del documento tal como llegó.
 *   La raíz es "". Una clave con `/` o `~` se escribe `~1` y `~0`, así que ninguna clave rompe la
 *   ruta, ni siquiera una inválida.
 * - `reason` sale de una lista cerrada (`DOCUMENT_PROBLEM_REASONS`). No es el código ni el
 *   mensaje de Zod: esos pueden cambiar con la librería.
 * - `params` trae los datos que completan la razón (el máximo, los valores permitidos, el nombre
 *   que no existe). Solo valores JSON llanos.
 *
 * No hay mensaje en texto: la pantalla traduce `reason` y `params` por sus claves de idioma, y el
 * agente los lee tal cual.
 */
import type { z } from "zod";
import { type DocumentDefinition, SCHEMA_VERSION_KEY } from "./documents";

export type ProblemParam = string | number | boolean | null | readonly (string | number)[];

/** Razones que puede dar la revisión de estructura, común a todo documento. */
export const STRUCTURE_PROBLEM_REASONS = [
  /** Lo recibido no es un objeto. */
  "not_an_object",
  /** No trae `schemaVersion`, o no es un entero desde 1. */
  "missing_version",
  /** Lo escribió una versión más nueva de la app: no se lee ni se guarda encima. */
  "newer_version",
  /** Falta un campo obligatorio. */
  "required",
  /** El campo no lleva ese tipo de valor. `params.expected`: el o los tipos que van. */
  "wrong_type",
  /** Una clave que el esquema no conoce. La ruta apunta a la clave. */
  "unknown_key",
  /** Un valor fuera de la lista. `params.allowed`: los que valen. */
  "not_allowed",
  /** Texto demasiado corto o largo. `params.minimum` / `params.maximum`, en caracteres. */
  "too_short",
  "too_long",
  /** Número fuera de rango. `params.minimum` / `params.maximum`. */
  "too_small",
  "too_large",
  /** Lista o mapa con muy pocos o demasiados elementos. */
  "too_few",
  "too_many",
  /** Texto que no calza con su forma. `params.format`, y `params.pattern` si es una expresión. */
  "bad_format",
  /** El nombre de una clave de un mapa no calza con su forma. La ruta apunta a la clave. */
  "bad_name",
  /** Cualquier otro rechazo del esquema. `params.detail` dice cuál. */
  "invalid",
  /** Hubo más problemas que el tope: se muestran los primeros `params.shown`. */
  "too_many_problems",
] as const;

export type StructureProblemReason = (typeof STRUCTURE_PROBLEM_REASONS)[number];

export interface DocumentProblem<R extends string = string> {
  readonly path: string;
  readonly reason: R;
  readonly params: Readonly<Record<string, ProblemParam>>;
}

/** Tope de problemas que se devuelven. Al pasarlo, el último es `too_many_problems`. */
export const MAX_DOCUMENT_PROBLEMS = 100;

/** Ruta en JSON Pointer (RFC 6901) a partir de los segmentos. */
export function jsonPointer(path: readonly PropertyKey[]): string {
  return path
    .map((segment) => `/${String(segment).replaceAll("~", "~0").replaceAll("/", "~1")}`)
    .join("");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** El valor que hay en `path` dentro de `root`, o `undefined` si no hay nada. */
function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  let node: unknown = root;
  for (const segment of path) {
    if (Array.isArray(node) && typeof segment === "number") node = node[segment];
    else if (isRecord(node) && typeof segment === "string" && Object.hasOwn(node, segment)) {
      node = node[segment];
    } else return undefined;
  }
  return node;
}

/**
 * El tipo JSON de un valor recibido. `Infinity` y `NaN` no son números de JSON (el texto `1e999` se
 * lee como `Infinity`, y al escribirlo queda `null`): se dicen como `non_finite_number`, no como el
 * `number` que se esperaba.
 */
export function jsonTypeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && !Number.isFinite(value)) return "non_finite_number";
  if (typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

/** Los tipos que pide Zod, con nombres de JSON: `int` es `integer`. */
function expectedName(expected: unknown): string {
  if (expected === "int") return "integer";
  if (expected === "record" || expected === "map") return "object";
  return String(expected);
}

/** Un tipo de la lista que Zod declara, sin el `string & {}` con que la deja abierta. */
type Literals<T> = T extends unknown ? (string extends T ? never : T) : never;

/** Los orígenes de un tope que Zod declara en su tipo, más `map`, que dice y no declara. */
type SizeOrigin = Literals<(z.core.$ZodIssueTooBig | z.core.$ZodIssueTooSmall)["origin"]> | "map";

type SizeKind = "text" | "number" | "list";

/**
 * Qué mide el tope de cada origen. La tabla es cerrada: si Zod suma un origen a su tipo, no
 * compila. `null` es que ninguna razón de la lista lo describe (JSON no tiene fechas ni archivos).
 * Un origen que no está aquí, o ninguno, sale `invalid`: no se adivina qué se midió (ADR 0167).
 */
export const SIZE_ORIGINS: Readonly<Record<SizeOrigin, SizeKind | null>> = {
  string: "text",
  number: "number",
  int: "number",
  bigint: "number",
  array: "list",
  set: "list",
  map: "list",
  date: null,
  file: null,
};

function isSizeOrigin(origin: unknown): origin is SizeOrigin {
  return typeof origin === "string" && Object.hasOwn(SIZE_ORIGINS, origin);
}

/** La razón de cada lado de un tope, según lo que mide. */
const SIZE_REASONS = {
  text: { too_big: "too_long", too_small: "too_short" },
  number: { too_big: "too_large", too_small: "too_small" },
  list: { too_big: "too_many", too_small: "too_few" },
} as const satisfies Record<SizeKind, Record<"too_big" | "too_small", StructureProblemReason>>;

interface Bound {
  readonly limit: number | null;
  readonly inclusive: boolean;
}

/** Si el tope `next` deja pasar menos que `previous`. A igual número, el exclusivo aprieta más. */
function isTighter(next: Bound, previous: Bound, upper: boolean): boolean {
  if (next.limit === null || previous.limit === null) return previous.limit === null;
  if (next.limit === previous.limit) return previous.inclusive && !next.inclusive;
  return upper ? next.limit < previous.limit : next.limit > previous.limit;
}

function numberParam(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return null;
}

/**
 * Traduce los problemas de Zod a problemas con ruta. `root` es el documento recibido: sirve para
 * saber si un campo falta o trae otro tipo. `base` antepone segmentos (para uniones anidadas).
 */
export function problemsFromZod(
  issues: readonly z.core.$ZodIssue[],
  root: unknown,
  base: readonly PropertyKey[] = [],
): DocumentProblem<StructureProblemReason>[] {
  const out: DocumentProblem<StructureProblemReason>[] = [];
  // Un campo puede pasar dos topes del mismo lado: un entero fuera del rango seguro pasa ese y el
  // suyo. Sale un solo problema, con el que más aprieta: cumplir el otro no alcanzaría.
  const bounds = new Map<string, { readonly index: number; readonly bound: Bound }>();
  for (const issue of issues) {
    const path = [...base, ...issue.path];
    const at = jsonPointer(path);
    switch (issue.code) {
      case "unrecognized_keys":
        for (const key of issue.keys) {
          out.push({ path: jsonPointer([...path, key]), reason: "unknown_key", params: {} });
        }
        break;
      case "invalid_type": {
        const value = valueAt(root, path);
        if (value === undefined) out.push({ path: at, reason: "required", params: {} });
        else {
          out.push({
            path: at,
            reason: "wrong_type",
            params: { expected: [expectedName(issue.expected)], received: jsonTypeName(value) },
          });
        }
        break;
      }
      case "invalid_value":
        out.push({
          path: at,
          reason: "not_allowed",
          params: { allowed: issue.values.map((v) => (typeof v === "number" ? v : String(v))) },
        });
        break;
      case "too_big":
      case "too_small": {
        const kind = isSizeOrigin(issue.origin) ? SIZE_ORIGINS[issue.origin] : null;
        if (kind === null) {
          out.push({ path: at, reason: "invalid", params: { detail: issue.code } });
          break;
        }
        const big = issue.code === "too_big";
        const reason = SIZE_REASONS[kind][issue.code];
        // Un límite exclusivo (mayor que 0) se dice como tal.
        const bound: Bound = {
          limit: numberParam(big ? issue.maximum : issue.minimum),
          inclusive: issue.inclusive !== false,
        };
        const problem: DocumentProblem<StructureProblemReason> = {
          path: at,
          reason,
          params: { [big ? "maximum" : "minimum"]: bound.limit, inclusive: bound.inclusive },
        };
        const key = `${at}\u0000${reason}`;
        const seen = bounds.get(key);
        if (!seen) {
          bounds.set(key, { index: out.length, bound });
          out.push(problem);
        } else if (isTighter(bound, seen.bound, big)) {
          bounds.set(key, { index: seen.index, bound });
          out[seen.index] = problem;
        }
        break;
      }
      case "invalid_format": {
        const params: Record<string, ProblemParam> = { format: issue.format };
        if ("pattern" in issue && typeof issue.pattern === "string") params.pattern = issue.pattern;
        out.push({ path: at, reason: "bad_format", params });
        break;
      }
      case "invalid_key": {
        const inner = issue.issues.find((i) => i.code === "invalid_format");
        const pattern = inner && "pattern" in inner ? inner.pattern : undefined;
        out.push({
          path: at,
          reason: "bad_name",
          params: typeof pattern === "string" ? { pattern } : {},
        });
        break;
      }
      case "invalid_union":
        // Sin `push(...lista)`: con cientos de miles de problemas pasa el tope de argumentos.
        for (const found of unionProblems(issue, path, root)) out.push(found);
        break;
      default:
        out.push({ path: at, reason: "invalid", params: { detail: issue.code } });
    }
  }
  return out;
}

/**
 * Los tipos que piden las ramas de una unión, si todas fallaron solo por el tipo del valor mismo
 * (también las uniones anidadas); si alguna aceptó el tipo y falló adentro, null.
 */
function typesExpected(branches: readonly (readonly z.core.$ZodIssue[])[]): string[] | null {
  const out = new Set<string>();
  for (const list of branches) {
    if (list.length === 0) return null;
    for (const issue of list) {
      if (issue.path.length > 0) return null;
      if (issue.code === "invalid_type") out.add(expectedName(issue.expected));
      else if (issue.code === "invalid_union" && !("discriminator" in issue)) {
        const inner = typesExpected(issue.errors);
        if (!inner) return null;
        for (const t of inner) out.add(t);
      } else return null;
    }
  }
  return [...out];
}

function unionProblems(
  issue: z.core.$ZodIssueInvalidUnion,
  path: readonly PropertyKey[],
  root: unknown,
): DocumentProblem<StructureProblemReason>[] {
  const at = jsonPointer(path);
  // Unión con discriminador: el problema es el discriminador mismo.
  // Zod solo llega al discriminador si el valor es un objeto, y la ruta ya apunta a esa clave.
  if ("discriminator" in issue && issue.errors.length === 0) {
    const raw = "options" in issue ? issue.options : undefined;
    const options = Array.isArray(raw)
      ? raw.map((o: unknown) => (typeof o === "number" ? o : String(o)))
      : [];
    const value = valueAt(root, path);
    if (value === undefined)
      return [{ path: at, reason: "required", params: { allowed: options } }];
    return [{ path: at, reason: "not_allowed", params: { allowed: options } }];
  }
  // Unión llana. Si ninguna rama aceptó siquiera el tipo, se dicen los tipos que van.
  const branches = issue.errors;
  const expected = typesExpected(branches);
  if (expected) {
    const value = valueAt(root, path);
    if (value === undefined) return [{ path: at, reason: "required", params: {} }];
    return [
      { path: at, reason: "wrong_type", params: { expected, received: jsonTypeName(value) } },
    ];
  }
  // Alguna rama aceptó el tipo y falló adentro: se dicen los problemas de esa rama. Si hay
  // varias, la que tiene menos problemas, y entre iguales la primera (el orden es estable).
  let best: readonly z.core.$ZodIssue[] | null = null;
  for (const list of branches) {
    if (typesExpected([list])) continue;
    if (best === null || list.length < best.length) best = list;
  }
  return best ? problemsFromZod(best, root, path) : [{ path: at, reason: "invalid", params: {} }];
}

/** Quita repetidos (misma ruta y razón) y corta en el tope, avisando con el último. */
export function finishProblems<R extends string>(
  problems: readonly DocumentProblem<R>[],
): DocumentProblem<R | "too_many_problems">[] {
  const seen = new Set<string>();
  const out: DocumentProblem<R | "too_many_problems">[] = [];
  // El tope cuenta problemas distintos: los repetidos no gastan lugar.
  for (const problem of problems) {
    const key = `${problem.path}\u0000${problem.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (out.length === MAX_DOCUMENT_PROBLEMS) {
      out.push({
        path: "",
        reason: "too_many_problems",
        params: { shown: MAX_DOCUMENT_PROBLEMS },
      });
      break;
    }
    out.push(problem);
  }
  return out;
}

export type DocumentCheck<T, R extends string = StructureProblemReason> =
  | { readonly ok: true; readonly value: T; readonly upgradedFrom: number | null }
  | { readonly ok: false; readonly problems: readonly DocumentProblem<R>[] };

/**
 * Revisa la estructura de un documento guardado de cualquier versión y, si está bien, lo
 * devuelve convertido a la versión actual. Los problemas apuntan al documento tal como llegó,
 * en la versión que declara.
 *
 * Un documento de una versión más nueva que la app no se acepta: sale `newer_version`, sin
 * mirar nada más, porque no se conoce su forma.
 *
 * Una conversión que falla con un documento válido es un error de la app, no del documento:
 * se lanza (código `internal`), como en `parse`.
 */
export function checkDocumentStructure<T>(
  definition: DocumentDefinition<T>,
  raw: unknown,
): DocumentCheck<T> {
  if (!isRecord(raw)) {
    return { ok: false, problems: [{ path: "", reason: "not_an_object", params: {} }] };
  }
  const versionPath = jsonPointer([SCHEMA_VERSION_KEY]);
  const { [SCHEMA_VERSION_KEY]: version, ...body } = raw;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    return {
      ok: false,
      problems: [{ path: versionPath, reason: "missing_version", params: {} }],
    };
  }
  if (version > definition.currentVersion) {
    return {
      ok: false,
      problems: [
        {
          path: versionPath,
          reason: "newer_version",
          params: { schemaVersion: version, currentVersion: definition.currentVersion },
        },
      ],
    };
  }
  const schema = definition.versions[version];
  if (!schema) throw new Error(`${definition.kind}: no schema for version ${version}`);
  let stored: ReturnType<typeof schema.safeParse>;
  try {
    stored = schema.safeParse(body);
  } catch (error) {
    // Zod agrega los problemas de cada parte con `push(...lista)`: con más de unos 125.000 en una
    // sola parte pasa el tope de argumentos y lanza RangeError. Solo llega ahí un documento con
    // problemas, así que se rechaza diciendo que son demasiados, sin ruta: no se pudieron juntar.
    // Quien define el documento acota antes lo que el esquema ve; esto es lo que pasa si no alcanzó.
    if (!(error instanceof RangeError)) throw error;
    return {
      ok: false,
      problems: [{ path: "", reason: "too_many_problems", params: { shown: 0 } }],
    };
  }
  if (!stored.success) {
    return { ok: false, problems: finishProblems(problemsFromZod(stored.error.issues, raw)) };
  }
  const { value, upgradedFrom } = definition.parse(raw);
  return { ok: true, value, upgradedFrom };
}
