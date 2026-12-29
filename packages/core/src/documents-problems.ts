/**
 * Problems of a saved document, with the path and reason of each one (ADR 0151).
 *
 * `defineDocument` throws an error at the first rejection, with Zod's problems inside. This file
 * translates them into a format of our own, stable and the same for a person as for an agent:
 *
 * { "path": "/widgets/0/layout/desktop/w", "reason": "too_large", "params": { "maximum": 12 } }
 *
 * - `path` is a JSON Pointer (RFC 6901) to the failing field, inside the document as it arrived.
 *   The root is "". A key with `/` or `~` is written `~1` and `~0`, so no key breaks the path, not
 *   even an invalid one.
 * - `reason` comes from a closed list (`DOCUMENT_PROBLEM_REASONS`). It is not Zod's code or
 *   message: those can change with the library.
 * - `params` brings the data that completes the reason (the maximum, the allowed values, the name
 *   that does not exist). Only plain JSON values.
 *
 * There is no message in text: the screen translates `reason` and `params` through its language
 * keys, and the agent reads them as they are.
 */
import type { z } from "zod";
import { type DocumentDefinition, SCHEMA_VERSION_KEY } from "./documents";

export type ProblemParam = string | number | boolean | null | readonly (string | number)[];

/** Reasons that the structure check can give, common to every document. */
export const STRUCTURE_PROBLEM_REASONS = [
  /** What was received is not an object. */
  "not_an_object",
  /** It does not carry `schemaVersion`, or it is not an integer from 1. */
  "missing_version",
  /** A newer version of the app wrote it: it is not read or saved over. */
  "newer_version",
  /** A mandatory field is missing. */
  "required",
  /** The field does not take that type of value. `params.expected`: the type or types that go. */
  "wrong_type",
  /** A key that the schema does not know. The path points to the key. */
  "unknown_key",
  /** A value outside the list. `params.allowed`: the ones that are valid. */
  "not_allowed",
  /** Text too short or long. `params.minimum` / `params.maximum`, in characters. */
  "too_short",
  "too_long",
  /** Number out of range. `params.minimum` / `params.maximum`. */
  "too_small",
  "too_large",
  /** List or map with too few or too many elements. */
  "too_few",
  "too_many",
  /**
   * Text that does not fit its form. `params.format`, and `params.pattern` if it is an expression.
   */
  "bad_format",
  /** The name of a map key does not fit its form. The path points to the key. */
  "bad_name",
  /** Any other rejection by the schema. `params.detail` says which. */
  "invalid",
  /** There were more problems than the cap: the first `params.shown` are shown. */
  "too_many_problems",
] as const;

export type StructureProblemReason = (typeof STRUCTURE_PROBLEM_REASONS)[number];

export interface DocumentProblem<R extends string = string> {
  readonly path: string;
  readonly reason: R;
  readonly params: Readonly<Record<string, ProblemParam>>;
}

/** Cap of problems returned. On going over it, the last one is `too_many_problems`. */
export const MAX_DOCUMENT_PROBLEMS = 100;

/** Path in JSON Pointer (RFC 6901) from the segments. */
export function jsonPointer(path: readonly PropertyKey[]): string {
  return path
    .map((segment) => `/${String(segment).replaceAll("~", "~0").replaceAll("/", "~1")}`)
    .join("");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The value at `path` inside `root`, or `undefined` if there is nothing. */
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
 * The JSON type of a received value. `Infinity` and `NaN` are not JSON numbers (the text `1e999` is
 * read as `Infinity`, and written back it is left as `null`): they are said as `non_finite_number`,
 * not as the `number` that was expected.
 */
export function jsonTypeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && !Number.isFinite(value)) return "non_finite_number";
  if (typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

/** The types Zod asks for, with JSON names: `int` is `integer`. */
function expectedName(expected: unknown): string {
  if (expected === "int") return "integer";
  if (expected === "record" || expected === "map") return "object";
  return String(expected);
}

/** A type of the list that Zod declares, without the `string & {}` with which it leaves it open. */
type Literals<T> = T extends unknown ? (string extends T ? never : T) : never;

/**
 * The origins of a cap that Zod declares in its type, plus `map`, which it says and does not
 * declare.
 */
type SizeOrigin = Literals<(z.core.$ZodIssueTooBig | z.core.$ZodIssueTooSmall)["origin"]> | "map";

type SizeKind = "text" | "number" | "list";

/**
 * What the cap of each origin measures. The table is closed: if Zod adds an origin to its type, it
 * does not compile. `null` means no reason in the list describes it (JSON has no dates or files).
 * An origin that is not here, or none, comes out `invalid`: what was measured is not guessed (ADR
 * 0167).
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

/** The reason for each side of a cap, according to what it measures. */
const SIZE_REASONS = {
  text: { too_big: "too_long", too_small: "too_short" },
  number: { too_big: "too_large", too_small: "too_small" },
  list: { too_big: "too_many", too_small: "too_few" },
} as const satisfies Record<SizeKind, Record<"too_big" | "too_small", StructureProblemReason>>;

interface Bound {
  readonly limit: number | null;
  readonly inclusive: boolean;
}

/**
 * Whether the cap `next` lets less through than `previous`. With the same number, the exclusive one
 * is tighter.
 */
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
 * Translates Zod's problems into problems with a path. `root` is the received document: it serves
 * to know whether a field is missing or brings another type. `base` prefixes segments (for nested
 * unions).
 */
export function problemsFromZod(
  issues: readonly z.core.$ZodIssue[],
  root: unknown,
  base: readonly PropertyKey[] = [],
): DocumentProblem<StructureProblemReason>[] {
  const out: DocumentProblem<StructureProblemReason>[] = [];
  // A field can break two caps on the same side: an integer outside the safe range breaks that one
  // and its own. A single problem comes out, with the tightest one: meeting the other would not be
  // enough.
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
        // An exclusive limit (greater than 0) is said as such.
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
        // Without `push(...list)`: with hundreds of thousands of problems it goes over the argument
        // limit.
        for (const found of unionProblems(issue, path, root)) out.push(found);
        break;
      default:
        out.push({ path: at, reason: "invalid", params: { detail: issue.code } });
    }
  }
  return out;
}

/**
 * The types that the branches of a union ask for, if they all failed only because of the type of
 * the value itself (nested unions too); if any of them accepted the type and failed inside, null.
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
  // Discriminated union: the problem is the discriminator itself. Zod only gets to the
  // discriminator if the value is an object, and the path already points to that key.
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
  // Plain union. If no branch even accepted the type, the types that go are said.
  const branches = issue.errors;
  const expected = typesExpected(branches);
  if (expected) {
    const value = valueAt(root, path);
    if (value === undefined) return [{ path: at, reason: "required", params: {} }];
    return [
      { path: at, reason: "wrong_type", params: { expected, received: jsonTypeName(value) } },
    ];
  }
  // Some branch accepted the type and failed inside: that branch's problems are said. If there are
  // several, the one with fewer problems, and among equals the first (the order is stable).
  let best: readonly z.core.$ZodIssue[] | null = null;
  for (const list of branches) {
    if (typesExpected([list])) continue;
    if (best === null || list.length < best.length) best = list;
  }
  return best ? problemsFromZod(best, root, path) : [{ path: at, reason: "invalid", params: {} }];
}

/** Removes repeats (same path and reason) and cuts at the cap, saying so with the last one. */
export function finishProblems<R extends string>(
  problems: readonly DocumentProblem<R>[],
): DocumentProblem<R | "too_many_problems">[] {
  const seen = new Set<string>();
  const out: DocumentProblem<R | "too_many_problems">[] = [];
  // The cap counts distinct problems: repeats do not take up room.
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
 * Checks the structure of a saved document of any version and, if it is fine, returns it converted
 * to the current version. The problems point to the document as it arrived, in the version it
 * declares.
 *
 * A document of a version newer than the app is not accepted: `newer_version` comes out, without
 * looking at anything else, because its shape is not known.
 *
 * A conversion that fails with a valid document is an error of the app, not of the document: it is
 * thrown (code `internal`), as in `parse`.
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
    // Zod adds the problems of each part with `push(...list)`: with more than about 125,000 in a
    // single part it goes over the argument limit and throws RangeError. Only a document with
    // problems gets there, so it is rejected saying there are too many, without a path: they could
    // not be gathered. Whoever defines the document bounds beforehand what the schema sees; this is
    // what happens if that was not enough.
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
