/**
 * The only thing in the app that opens a connection's secrets. It seals on saving, opens on using,
 * and delivers the connector always wrapped with `guardConnector`, so that nothing it returns
 * brings a secret.
 *
 * No route or screen imports it: the connection service (`connections.ts`) uses it and, in the
 * following tasks, the catalog and the query engine. A test (`connection-boundary.test.ts`)
 * enforces it: that way no route can return a secret, because none gets to have it.
 */

import { createHash } from "node:crypto";
import {
  type AnyConnector,
  type ConnectorLog,
  type ConnectorNetwork,
  type ConnectorRegistry,
  type ConnectorSession,
  type FieldValue,
  type FieldValues,
  guardConnector,
  misshapenAddresses,
  readStoredConfig,
  type SecretRedactor,
  type SettingsErrorReason,
  secretRedactor,
  settingsErrorReason,
} from "@mixto/connectors";
import { AppError, type SecretBox, secretErrorReason } from "@mixto/core";
import {
  connection,
  connectionSecret,
  connectionSecretContext,
  type DatabaseExecutor,
} from "@mixto/db";
import { and, eq, inArray, isNull } from "drizzle-orm";

/** A saved connection, as whoever opens it reads it. */
export interface StoredConnection {
  id: string;
  workspaceId: string;
  connectorId: string;
  settingsVersion: number;
  config: unknown;
}

/**
 * Why the saved data could not be read:
 * - `unknown_connector`: the connection's connector is not installed.
 * - `unreadable_secrets`: some secret does not open (it was sealed with a key that is no longer
 *   there, or it was altered). It has to be typed again.
 * - The reasons of `readStoredConfig`: newer version, fields that do not fit, broken conversion.
 */
export type ConnectionProblem = "unknown_connector" | "unreadable_secrets" | SettingsErrorReason;

/** What is saved, opened: today's values, or what could be read and why no more. */
export interface OpenedConfig {
  /** The values in today's version of the connector. With a problem, what is saved as is. */
  values: FieldValues;
  problem: ConnectionProblem | null;
  /** The fields that have a saved secret, whether it opens or not. */
  stored: readonly string[];
  /**
   * The values of the saved secrets that opened, wherever they are today. They are for
   * `guardConnector`: a conversion may have left one in a field that today is readable.
   *
   * An address without the form its field declares is here too: nobody knows what it carries, so it is
   * treated as a secret in everything that comes out (ADR 0295).
   */
  secrets: readonly string[];
  /** Hides the opened secrets. For everything that goes out from here. */
  redactor: SecretRedactor;
}

function isFieldValue(value: unknown): value is FieldValue {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** The saved readable values, as is. What is not a field value is ignored. */
export function storedPlain(config: unknown): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  if (config === null || typeof config !== "object" || Array.isArray(config)) return out;
  for (const [key, value] of Object.entries(config)) if (isFieldValue(value)) out[key] = value;
  return out;
}

/** Seals the secrets of a connection and replaces those it had. It goes inside the transaction. */
export async function replaceSecrets(
  tx: DatabaseExecutor,
  box: SecretBox,
  target: { workspaceId: string; connectionId: string },
  secrets: Readonly<Record<string, string>>,
): Promise<void> {
  await tx.delete(connectionSecret).where(eq(connectionSecret.connectionId, target.connectionId));
  const rows = [];
  for (const [field, plain] of Object.entries(secrets)) {
    const context = connectionSecretContext(target.workspaceId, target.connectionId, field);
    const value = await box.seal(plain, context);
    rows.push({ ...target, field, value, keyId: box.keyIdOf(value) });
  }
  if (rows.length > 0) await tx.insert(connectionSecret).values(rows);
}

/** The fields with a saved secret, per connection. Never the values. */
export async function storedSecretFields(
  db: DatabaseExecutor,
  connectionIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (connectionIds.length === 0) return out;
  const rows = await db
    .select({ connectionId: connectionSecret.connectionId, field: connectionSecret.field })
    .from(connectionSecret)
    .where(inArray(connectionSecret.connectionId, [...connectionIds]))
    .orderBy(connectionSecret.field);
  for (const row of rows)
    out.set(row.connectionId, [...(out.get(row.connectionId) ?? []), row.field]);
  return out;
}

/**
 * A fingerprint of the saved secrets of a connection, without opening them: the SHA-256 of their
 * sealed text, field by field. Only the fingerprint comes out, never the sealed text. It changes
 * each time a secret is written, even if it is the same (the sealing carries a random number), and
 * on rotating the master key. `null` if the connection has none. The key of the result cache uses
 * it (ADR 0041): another credential, another key.
 */
export async function sealedSecretsStamp(
  db: DatabaseExecutor,
  target: { workspaceId: string; connectionId: string },
): Promise<string | null> {
  const rows = await db
    .select({ field: connectionSecret.field, value: connectionSecret.value })
    .from(connectionSecret)
    .where(
      and(
        eq(connectionSecret.connectionId, target.connectionId),
        eq(connectionSecret.workspaceId, target.workspaceId),
      ),
    )
    .orderBy(connectionSecret.field);
  if (rows.length === 0) return null;
  return createHash("sha256")
    .update(JSON.stringify(rows.map((row) => [row.field, row.value])), "utf8")
    .digest("hex");
}

/** Opens the saved secrets. Those that do not open are left out and named. */
async function openSecrets(
  db: DatabaseExecutor,
  box: SecretBox,
  stored: StoredConnection,
): Promise<{ values: Record<string, string>; stored: string[]; unreadable: string[] }> {
  const rows = await db
    .select({ field: connectionSecret.field, value: connectionSecret.value })
    .from(connectionSecret)
    .where(
      and(
        eq(connectionSecret.connectionId, stored.id),
        eq(connectionSecret.workspaceId, stored.workspaceId),
      ),
    );
  const values: Record<string, string> = {};
  const unreadable: string[] = [];
  for (const row of rows) {
    const context = connectionSecretContext(stored.workspaceId, stored.id, row.field);
    try {
      values[row.field] = await box.open(row.value, context);
    } catch (error) {
      if (secretErrorReason(error) === null) throw error;
      unreadable.push(row.field);
    }
  }
  return { values, stored: rows.map((row) => row.field).sort(), unreadable };
}

/**
 * The complete data of a saved connection, secrets included, in today's version of the connector.
 * If it cannot be read whole, it returns what there is and why; it never throws an error that
 * brings a secret.
 */
export async function openStoredConfig(
  db: DatabaseExecutor,
  box: SecretBox,
  connector: AnyConnector,
  stored: StoredConnection,
): Promise<OpenedConfig> {
  const { values: secrets, stored: fields, unreadable } = await openSecrets(db, box, stored);
  const raw = { ...storedPlain(stored.config), ...secrets };
  const hidden = [
    ...Object.values(secrets),
    ...misshapenAddresses(connector.manifest.config.fields, raw).map(({ value }) => value),
  ];
  const redactor = secretRedactor(hidden);
  const opened = { stored: fields, secrets: hidden, redactor };
  if (unreadable.length > 0) return { ...opened, values: raw, problem: "unreadable_secrets" };
  try {
    const values = readStoredConfig(connector, {
      settingsVersion: stored.settingsVersion,
      values: raw,
    });
    return { ...opened, values, problem: null };
  } catch (error) {
    // The conversion receives the secrets: its error, and its cause, may bring them.
    const reason = settingsErrorReason(error);
    if (reason === null) throw redactor.error(error);
    return { ...opened, values: raw, problem: reason };
  }
}

/** What whoever opens a saved connection needs. */
export interface VaultDeps {
  db: DatabaseExecutor;
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  log: ConnectorLog;
}

/**
 * Opens a session over a saved connection, with the connector wrapped. It asks no permissions:
 * whoever asks for it already decided (the engine asks about the query, not about the connection).
 */
export async function openConnectionSession(
  deps: VaultDeps,
  target: { workspaceId: string; connectionId: string; signal: AbortSignal },
): Promise<{ connector: AnyConnector; session: ConnectorSession }> {
  const [row] = await deps.db
    .select({
      id: connection.id,
      workspaceId: connection.workspaceId,
      connectorId: connection.connectorId,
      settingsVersion: connection.settingsVersion,
      config: connection.config,
    })
    .from(connection)
    .where(
      and(
        eq(connection.id, target.connectionId),
        eq(connection.workspaceId, target.workspaceId),
        // A connection that is being removed (ADR 0056) no longer opens sessions.
        isNull(connection.deletingAt),
      ),
    );
  if (!row) throw new AppError("not_found", "Connection not found");
  const installed = deps.registry.get(row.connectorId);
  if (!installed) {
    throw new AppError("validation_failed", "The connector of this connection is not installed", {
      details: { reason: "unknown_connector" },
    });
  }
  const opened = await openStoredConfig(deps.db, deps.box, installed, row);
  if (opened.problem !== null) {
    throw new AppError("validation_failed", "The stored connection settings cannot be read", {
      details: { reason: opened.problem },
    });
  }
  const connector = guardConnector(installed, opened.secrets);
  const session = await connector.open(opened.values, {
    signal: target.signal,
    network: deps.network,
    log: deps.log,
  });
  return { connector, session };
}
