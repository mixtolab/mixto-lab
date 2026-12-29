/**
 * Saved documents with a schema version. Everything the app stores as a document (the theme, the
 * datasets, the pages and whatever comes) carries `schemaVersion` at the root. The problems with
 * the path and reason of each one come out of `documents-problems.ts` (ADR 0151).
 *
 * Rules:
 * - A published version never changes. To change the shape, a new version is added with its
 *   conversion from the previous one.
 * - When reading, a document of an earlier version is converted step by step up to the current one,
 *   and each step is validated against the schema of the version it arrives at.
 * - A document of a version newer than the app is rejected: nothing is guessed or trimmed. Whoever
 *   reads it receives the reason `newer_version` and must not save over it.
 * - `schemaVersion` is a reserved key: no document schema declares it.
 *
 * The test `documents.contract.test.ts` enforces the rules with the frozen schemas in
 * `packages/core/schemas` and the examples of each version in `packages/core/fixtures`.
 */
import type { z } from "zod";
import { AppError, isAppError } from "./errors";

/** Reserved key that every saved document carries at the root. */
export const SCHEMA_VERSION_KEY = "schemaVersion";

/**
 * Why a document was rejected. It goes in `details.reason` of the error.
 * - `not_an_object`: what is stored is not an object.
 * - `missing_version`: it does not carry `schemaVersion`, or it is not an integer from 1.
 * - `newer_version`: a newer version of the app wrote it. It is not a damaged document: it is fixed
 *   by updating the app, and meanwhile it is not saved over.
 * - `schema_mismatch`: it does not fit the schema of the version it declares.
 * - `reserved_key`: when saving, the value brings the reserved key `schemaVersion`.
 * - `upgrade_failed`: the document was valid in its version and the conversion failed. It is an
 *   error of the app, not of the document, and comes out with code `internal`.
 */
export type DocumentErrorReason =
  | "not_an_object"
  | "missing_version"
  | "newer_version"
  | "schema_mismatch"
  | "reserved_key"
  | "upgrade_failed";

const REASONS: ReadonlySet<string> = new Set<DocumentErrorReason>([
  "not_an_object",
  "missing_version",
  "newer_version",
  "schema_mismatch",
  "reserved_key",
  "upgrade_failed",
]);

function isReason(value: unknown): value is DocumentErrorReason {
  return typeof value === "string" && REASONS.has(value);
}

/** The reason why `parse` or `serialize` rejected a document, or null if it is another error. */
export function documentErrorReason(error: unknown): DocumentErrorReason | null {
  if (!isAppError(error)) return null;
  const reason = error.details.reason;
  return isReason(reason) ? reason : null;
}

export type Upgrade = (previous: unknown) => unknown;

export interface DocumentDefinition<T> {
  /** Stable name of the document type, for example "theme". */
  readonly kind: string;
  /** Current version: the highest of `versions`. */
  readonly currentVersion: number;
  /** Schema of each published version, from 1. */
  readonly versions: Readonly<Record<number, z.ZodType>>;
  /** Conversion from version N to N+1, for each N lower than the current one. */
  readonly upgrades: Readonly<Record<number, Upgrade>>;
  /** Reads a saved document of any version and returns it in the current version. */
  parse(raw: unknown): { value: T; upgradedFrom: number | null };
  /** Validates a document in the current version and gives it its version number. */
  serialize(value: T): Record<string, unknown> & { schemaVersion: number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const KIND = /^[a-z][a-z0-9-]*$/;
const VERSION_KEY = /^[1-9]\d*$/;

export function defineDocument<S extends z.ZodType<Record<string, unknown>>>(options: {
  kind: string;
  versions: Record<number, z.ZodType>;
  current: S;
  upgrades: Record<number, Upgrade>;
}): DocumentDefinition<z.output<S>> {
  const { kind, current } = options;
  // The document type names files (frozen schemas and examples).
  if (!KIND.test(kind)) {
    throw new Error(`${kind}: kind must be lowercase letters, digits and dashes`);
  }
  const versions: Readonly<Record<number, z.ZodType>> = Object.freeze({ ...options.versions });
  const upgrades: Readonly<Record<number, Upgrade>> = Object.freeze({ ...options.upgrades });

  const keys = Object.keys(versions);
  const numbers = keys.map(Number).sort((a, b) => a - b);
  if (!keys.every((k) => VERSION_KEY.test(k)) || numbers.some((n, i) => n !== i + 1)) {
    throw new Error(`${kind}: versions must be 1..N without gaps`);
  }
  const currentVersion = numbers.at(-1) ?? 0;
  if (currentVersion < 1 || versions[currentVersion] !== current) {
    throw new Error(`${kind}: "current" must be the schema of the highest version`);
  }
  for (let n = 1; n < currentVersion; n += 1) {
    if (typeof upgrades[n] !== "function") {
      throw new Error(`${kind}: missing upgrade from version ${n} to ${n + 1}`);
    }
  }
  // A conversion that leads to no version is an error when declaring, not something to ignore.
  for (const key of Object.keys(upgrades)) {
    const n = Number(key);
    if (!VERSION_KEY.test(key) || n >= currentVersion) {
      throw new Error(`${kind}: upgrade from version ${key} has no version ${n + 1} to reach`);
    }
  }

  const rejected = (
    reason: DocumentErrorReason,
    message: string,
    details: Record<string, unknown> = {},
  ) =>
    new AppError("validation_failed", `${kind}: ${message}`, {
      details: { kind, reason, ...details },
    });

  const upgradeFailed = (from: number, message: string, cause?: unknown) =>
    new AppError("internal", `${kind}: ${message}`, {
      details: { kind, reason: "upgrade_failed", schemaVersion: from },
      ...(cause === undefined ? {} : { cause }),
    });

  const schemaOf = (version: number): z.ZodType => {
    const schema = versions[version];
    if (!schema) throw new Error(`${kind}: no schema for version ${version}`);
    return schema;
  };

  return Object.freeze({
    kind,
    currentVersion,
    versions,
    upgrades,

    parse(raw: unknown) {
      if (!isRecord(raw)) throw rejected("not_an_object", "document must be an object");
      const { [SCHEMA_VERSION_KEY]: schemaVersion, ...body } = raw;
      if (
        typeof schemaVersion !== "number" ||
        !Number.isSafeInteger(schemaVersion) ||
        schemaVersion < 1
      ) {
        throw rejected("missing_version", "document has no valid schemaVersion");
      }
      if (schemaVersion > currentVersion) {
        throw rejected(
          "newer_version",
          `document version ${schemaVersion} is newer than this app (${currentVersion})`,
          { schemaVersion, currentVersion },
        );
      }
      const stored = schemaOf(schemaVersion).safeParse(body);
      if (!stored.success) {
        throw rejected("schema_mismatch", `document does not match version ${schemaVersion}`, {
          schemaVersion,
          issues: stored.error.issues,
        });
      }
      let data: unknown = stored.data;
      for (let n = schemaVersion; n < currentVersion; n += 1) {
        const upgrade = upgrades[n];
        if (!upgrade) throw upgradeFailed(n, `missing upgrade from version ${n}`);
        let next: unknown;
        try {
          next = upgrade(data);
        } catch (cause) {
          throw upgradeFailed(n, `upgrade from version ${n} to ${n + 1} threw`, cause);
        }
        // The document was valid in version n: if the result does not fit n+1, the conversion is
        // wrong. The document is not blamed.
        const upgraded = schemaOf(n + 1).safeParse(next);
        if (!upgraded.success) {
          throw upgradeFailed(
            n,
            `upgrade from version ${n} to ${n + 1} produced an invalid document`,
            upgraded.error,
          );
        }
        data = upgraded.data;
      }
      return {
        // `data` already went through the current schema: it was read in that version or the last
        // step validated it.
        value: data as z.output<S>,
        upgradedFrom: schemaVersion < currentVersion ? schemaVersion : null,
      };
    },

    serialize(value: z.output<S>) {
      const checked = current.safeParse(value);
      if (!checked.success) {
        throw rejected("schema_mismatch", `document does not match version ${currentVersion}`, {
          schemaVersion: currentVersion,
          issues: checked.error.issues,
        });
      }
      const data: unknown = checked.data;
      if (!isRecord(data)) throw rejected("not_an_object", "document must be an object");
      if (Object.hasOwn(data, SCHEMA_VERSION_KEY)) {
        throw rejected("reserved_key", `"${SCHEMA_VERSION_KEY}" is reserved for the version`);
      }
      return { [SCHEMA_VERSION_KEY]: currentVersion, ...data };
    },
  });
}
