/**
 * Documentos guardados con versión de esquema. Todo lo que la app guarda como documento (el tema,
 * los datasets, las páginas y los que vengan) lleva `schemaVersion` en la raíz. Los problemas
 * con ruta y razón de cada uno salen de `documents-problems.ts` (ADR 0151).
 *
 * Reglas:
 * - Una versión publicada no cambia nunca. Para cambiar la forma se agrega una versión nueva
 *   con su conversión desde la anterior.
 * - Al leer, un documento de una versión anterior se convierte paso a paso hasta la actual, y
 *   cada paso se valida contra el esquema de la versión a la que llega.
 * - Un documento de una versión más nueva que la app se rechaza: no se adivina ni se recorta.
 *   Quien lo lee recibe el motivo `newer_version` y no debe guardar encima.
 * - `schemaVersion` es una clave reservada: ningún esquema de documento la declara.
 *
 * La prueba `documents.contract.test.ts` hace cumplir las reglas con los esquemas congelados en
 * `packages/core/schemas` y los ejemplos de cada versión en `packages/core/fixtures`.
 */
import type { z } from "zod";
import { AppError, isAppError } from "./errors";

/** Clave reservada que lleva todo documento guardado en la raíz. */
export const SCHEMA_VERSION_KEY = "schemaVersion";

/**
 * Por qué se rechazó un documento. Va en `details.reason` del error.
 * - `not_an_object`: lo guardado no es un objeto.
 * - `missing_version`: no trae `schemaVersion`, o no es un entero desde 1.
 * - `newer_version`: lo escribió una versión más nueva de la app. No es un documento dañado:
 *   se arregla actualizando la app, y mientras tanto no se guarda encima.
 * - `schema_mismatch`: no calza con el esquema de la versión que declara.
 * - `reserved_key`: al guardar, el valor trae la clave reservada `schemaVersion`.
 * - `upgrade_failed`: el documento era válido en su versión y la conversión falló. Es un error
 *   de la app, no del documento, y sale con código `internal`.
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

/** El motivo por el que `parse` o `serialize` rechazó un documento, o null si es otro error. */
export function documentErrorReason(error: unknown): DocumentErrorReason | null {
  if (!isAppError(error)) return null;
  const reason = error.details.reason;
  return isReason(reason) ? reason : null;
}

export type Upgrade = (previous: unknown) => unknown;

export interface DocumentDefinition<T> {
  /** Nombre estable del tipo de documento, por ejemplo "theme". */
  readonly kind: string;
  /** Versión actual: la más alta de `versions`. */
  readonly currentVersion: number;
  /** Esquema de cada versión publicada, desde la 1. */
  readonly versions: Readonly<Record<number, z.ZodType>>;
  /** Conversión de la versión N a la N+1, para cada N menor que la actual. */
  readonly upgrades: Readonly<Record<number, Upgrade>>;
  /** Lee un documento guardado de cualquier versión y lo devuelve en la versión actual. */
  parse(raw: unknown): { value: T; upgradedFrom: number | null };
  /** Valida un documento en la versión actual y le pone su número de versión. */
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
  // El tipo de documento da nombre a archivos (esquemas congelados y ejemplos).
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
  // Una conversión que no lleva a ninguna versión es un error al declarar, no algo que ignorar.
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
        // El documento era válido en la versión n: si el resultado no calza con la n+1, la
        // conversión está mal. No se culpa al documento.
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
        // `data` ya pasó por el esquema actual: lo leyó en esa versión o lo validó el último paso.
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
