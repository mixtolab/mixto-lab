/**
 * Lo que se guarda de un conector: los datos de una conexión y las opciones de un recurso.
 * Igual que todo documento guardado, lleva su versión (`settingsVersion`), y cambiar sus campos
 * exige subir la versión y entregar la conversión desde la anterior.
 *
 * Al leer:
 * - Lo guardado con una versión anterior se convierte paso a paso hasta la actual y después se
 *   valida contra los campos de hoy.
 * - Lo guardado con una versión más nueva que el conector instalado se rechaza
 *   (`newer_version`): no se adivina ni se recorta, y no se guarda encima.
 *
 * La conversión recibe los valores completos, secretos incluidos, ya abiertos. Ningún error de
 * aquí trae un valor.
 */
import { AppError, isAppError } from "@mixto/core";
import type { AnyConnector, SettingsUpgrade } from "./connector";
import { type ConnectorField, type FieldValues, parseFieldValues, secretKeysOf } from "./fields";
import type { ConnectorManifest } from "./manifest";

/** Lo guardado, con la versión con que se escribió. */
export interface StoredSettings {
  readonly settingsVersion: number;
  readonly values: unknown;
}

/**
 * Por qué se rechazó lo guardado. Va en `details.reason` del error.
 * - `missing_version`: no trae versión, o no es un entero desde 1.
 * - `newer_version`: lo escribió una versión más nueva del conector. Se arregla actualizando.
 * - `invalid_fields`: no calza con los campos del conector.
 * - `upgrade_failed`: la conversión falló. Es un error del conector, no de lo guardado.
 */
export type SettingsErrorReason =
  | "missing_version"
  | "newer_version"
  | "invalid_fields"
  | "upgrade_failed";

const REASONS: ReadonlySet<string> = new Set<SettingsErrorReason>([
  "missing_version",
  "newer_version",
  "invalid_fields",
  "upgrade_failed",
]);

/** El motivo por el que se rechazó lo guardado, o null si es otro error. */
export function settingsErrorReason(error: unknown): SettingsErrorReason | null {
  if (!isAppError(error)) return null;
  const reason = error.details.reason;
  return typeof reason === "string" && REASONS.has(reason) ? (reason as SettingsErrorReason) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type Part = "config" | "resource";

function readStored(
  connector: AnyConnector,
  part: Part,
  fields: readonly ConnectorField[],
  stored: StoredSettings,
): FieldValues {
  const { id, settingsVersion: current } = connector.manifest;
  const version = stored.settingsVersion;
  const rejected = (reason: SettingsErrorReason, message: string, details: object = {}) =>
    new AppError("validation_failed", `${id}: ${message}`, {
      details: { connector: id, part, reason, ...details },
    });
  const upgradeFailed = (from: number, message: string, cause?: unknown) =>
    new AppError("internal", `${id}: ${message}`, {
      details: { connector: id, part, reason: "upgrade_failed", settingsVersion: from },
      ...(cause === undefined ? {} : { cause }),
    });

  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    throw rejected("missing_version", "stored settings have no valid version");
  }
  if (version > current) {
    throw rejected(
      "newer_version",
      `stored settings version ${version} is newer than this connector (${current})`,
      { settingsVersion: version, currentVersion: current },
    );
  }
  let values: unknown = stored.values;
  for (let step = version; step < current; step += 1) {
    const upgrade: SettingsUpgrade | undefined = connector.upgrades[step]?.[part];
    // Un paso sin función para esta parte dice que esta parte no cambió.
    if (!upgrade) continue;
    if (!isRecord(values)) throw upgradeFailed(step, "stored settings are not an object");
    try {
      values = upgrade(values);
    } catch (cause) {
      throw upgradeFailed(step, `upgrade from settings version ${step} threw`, cause);
    }
  }
  const result = parseFieldValues(fields, values);
  if (result.ok) return result.values;
  throw rejected("invalid_fields", "stored settings do not match the connector fields", {
    settingsVersion: version,
    problems: result.problems,
  });
}

/** Los datos de una conexión, convertidos a la versión actual y validados. */
export function readStoredConfig(connector: AnyConnector, stored: StoredSettings): FieldValues {
  return readStored(connector, "config", connector.manifest.config.fields, stored);
}

/** Las opciones de un recurso, convertidas a la versión actual y validadas. */
export function readStoredResourceOptions(
  connector: AnyConnector,
  stored: StoredSettings,
): FieldValues {
  const { manifest } = connector;
  const fields = manifest.family === "sql" ? [] : manifest.resource.fields;
  return readStored(connector, "resource", fields, stored);
}

/**
 * Separa los datos de una conexión en lo que se guarda legible y lo que se guarda cifrado,
 * según lo que el manifiesto marca como secreto.
 */
export function splitSecrets(
  manifest: ConnectorManifest,
  values: FieldValues,
): { readonly plain: FieldValues; readonly secrets: Readonly<Record<string, string>> } {
  const secretKeys = new Set(secretKeysOf(manifest.config.fields));
  const plain: Record<string, string | number | boolean> = {};
  const secrets: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (secretKeys.has(key) && typeof value === "string") secrets[key] = value;
    else plain[key] = value;
  }
  return { plain: Object.freeze(plain), secrets: Object.freeze(secrets) };
}
