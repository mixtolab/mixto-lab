/**
 * What is stored of a connector: the data of a connection and the options of a resource. Like every
 * stored document, it carries its version (`settingsVersion`), and changing its fields demands
 * raising the version and delivering the conversion from the previous one.
 *
 * On reading:
 * - What was stored with an earlier version is converted step by step up to the current one and
 *   then validated against today's fields.
 * - What was stored with a version newer than the installed connector is rejected
 *   (`newer_version`): it is not guessed or trimmed, and not saved over.
 *
 * The conversion receives the complete values, secrets included, already opened. No error here
 * brings a value.
 */
import { AppError, isAppError } from "@mixto/core";
import type { AnyConnector, SettingsUpgrade } from "./connector";
import { type ConnectorField, type FieldValues, parseFieldValues, secretKeysOf } from "./fields";
import type { ConnectorManifest } from "./manifest";

/** What is stored, with the version it was written with. */
export interface StoredSettings {
  readonly settingsVersion: number;
  readonly values: unknown;
}

/**
 * Why what was stored was rejected. It goes in the error's `details.reason`.
 * - `missing_version`: it brings no version, or it is not an integer from 1.
 * - `newer_version`: a newer version of the connector wrote it. It is fixed by updating.
 * - `invalid_fields`: it does not match the connector fields.
 * - `upgrade_failed`: the conversion failed. It is an error of the connector, not of what was
 *   stored.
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

/** The reason what was stored was rejected, or null if it is another error. */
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
    // A step without a function for this part says this part did not change.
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

/** The data of a connection, converted to the current version and validated. */
export function readStoredConfig(connector: AnyConnector, stored: StoredSettings): FieldValues {
  return readStored(connector, "config", connector.manifest.config.fields, stored);
}

/** The options of a resource, converted to the current version and validated. */
export function readStoredResourceOptions(
  connector: AnyConnector,
  stored: StoredSettings,
): FieldValues {
  const { manifest } = connector;
  const fields = manifest.family === "sql" ? [] : manifest.resource.fields;
  return readStored(connector, "resource", fields, stored);
}

/**
 * Splits the data of a connection into what is stored readable and what is stored encrypted,
 * according to what the manifest marks as secret.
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
