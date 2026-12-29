/**
 * Lo único de la app que abre los secretos de una conexión. Sella al guardar, abre al usar, y
 * entrega el conector siempre envuelto con `guardConnector`, para que nada de lo que devuelva
 * traiga un secreto.
 *
 * No lo importa ninguna ruta ni pantalla: lo usan el servicio de conexiones (`connections.ts`)
 * y, en las tareas que siguen, el catálogo y el motor de consultas. Una prueba
 * (`connection-boundary.test.ts`) lo hace cumplir: así ninguna ruta puede devolver un secreto,
 * porque ninguna llega a tenerlo.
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

/** Una conexión guardada, como la lee quien la abre. */
export interface StoredConnection {
  id: string;
  workspaceId: string;
  connectorId: string;
  settingsVersion: number;
  config: unknown;
}

/**
 * Por qué no se pudieron leer los datos guardados:
 * - `unknown_connector`: el conector de la conexión no está instalado.
 * - `unreadable_secrets`: algún secreto no abre (se selló con una llave que ya no está, o se
 *   alteró). Hay que escribirlo de nuevo.
 * - Los motivos de `readStoredConfig`: versión más nueva, campos que no calzan, conversión rota.
 */
export type ConnectionProblem = "unknown_connector" | "unreadable_secrets" | SettingsErrorReason;

/** Lo guardado, abierto: los valores de hoy, o lo que se pudo leer y por qué no más. */
export interface OpenedConfig {
  /** Los valores en la versión de hoy del conector. Con un problema, lo guardado tal cual. */
  values: FieldValues;
  problem: ConnectionProblem | null;
  /** Los campos que tienen un secreto guardado, abra o no. */
  stored: readonly string[];
  /**
   * Los valores de los secretos guardados que abrieron, estén donde estén hoy. Son para
   * `guardConnector`: una conversión pudo dejar uno en un campo que hoy es legible.
   *
   * An address without the form its field declares is here too: nobody knows what it carries, so it is
   * treated as a secret in everything that comes out (ADR 0295).
   */
  secrets: readonly string[];
  /** Oculta los secretos abiertos. Para todo lo que salga de aquí. */
  redactor: SecretRedactor;
}

function isFieldValue(value: unknown): value is FieldValue {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** Los valores legibles guardados, tal cual. Lo que no es un valor de campo se ignora. */
export function storedPlain(config: unknown): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  if (config === null || typeof config !== "object" || Array.isArray(config)) return out;
  for (const [key, value] of Object.entries(config)) if (isFieldValue(value)) out[key] = value;
  return out;
}

/** Sella los secretos de una conexión y reemplaza los que tenía. Va dentro de la transacción. */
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

/** Los campos con un secreto guardado, por conexión. Nunca los valores. */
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
 * Una huella de los secretos guardados de una conexión, sin abrirlos: el SHA-256 de su texto
 * sellado, campo por campo. Solo sale la huella, nunca el texto sellado. Cambia cada vez que se
 * escribe un secreto, aunque sea el mismo (el sellado lleva un número al azar), y al rotar la
 * llave maestra. `null` si la conexión no tiene ninguno. La usa la llave de la caché de
 * resultados (ADR 0041): otra credencial, otra llave.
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

/** Abre los secretos guardados. Los que no abren quedan fuera y se nombran. */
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
 * Los datos completos de una conexión guardada, secretos incluidos, en la versión de hoy del
 * conector. Si no se pueden leer enteros, devuelve lo que hay y por qué; nunca lanza un error
 * que traiga un secreto.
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
    // La conversión recibe los secretos: su error, y su causa, pueden traerlos.
    const reason = settingsErrorReason(error);
    if (reason === null) throw redactor.error(error);
    return { ...opened, values: raw, problem: reason };
  }
}

/** Lo que necesita quien abre una conexión guardada. */
export interface VaultDeps {
  db: DatabaseExecutor;
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  log: ConnectorLog;
}

/**
 * Abre una sesión sobre una conexión guardada, con el conector envuelto. No pregunta permisos:
 * quien la pide ya decidió (el motor pregunta por la consulta, no por la conexión).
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
        // Una conexión que se está quitando (ADR 0056) ya no abre sesiones.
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
