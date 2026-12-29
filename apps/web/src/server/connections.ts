/**
 * Conexiones a fuentes de datos: crear, ver, cambiar, borrar y probar. Es lo que usan las rutas
 * y pantallas de conexiones (tarea 6 de F1).
 *
 * Nada de lo que devuelve trae un secreto:
 * - Los datos legibles van en `connection.config`; los secretos, sellados uno por campo en
 *   `connection_secret` (ver `connection-vault.ts`, lo único que los abre).
 * - De un secreto se dice solo que está guardado (`storedSecrets`), nunca su valor.
 * - Al cambiar una conexión, un secreto que no se escribe se conserva: la pantalla no necesita
 *   tenerlo para mostrarlo ni para guardarlo de nuevo. Pero solo mientras no cambie ningún
 *   dato legible: si cambia a dónde o cómo se conecta, hay que escribir de nuevo sus secretos.
 *   Si no, quien administra conexiones podría apuntar una conexión ajena a un servidor suyo y
 *   recibir ahí la contraseña guardada, que la app nunca le muestra.
 * - El conector se llama envuelto (`guardConnector`): su diagnóstico, sus errores y lo que
 *   escribe en el registro salen sin los secretos de la conexión.
 *
 * Crear una conexión y cambiar su destino o sus secretos cuentan en el límite de pruebas (ADR 0244). Con lo escrito se puede llegar a la fuente por el catálogo, una carga o una
 * consulta, así que el límite se cobra al escribirlo y no en cada camino que la abre.
 *
 * Todo pide `connection.manage`. Cada cambio deja su fila de auditoría en la misma transacción,
 * con los nombres de los campos cifrados y nunca sus valores.
 */

import {
  type AnyConnector,
  assertTypedValues,
  type ConnectorNetwork,
  type ConnectorRegistry,
  type FieldValue,
  type FieldValues,
  guardConnector,
  hasControlCharacters,
  misshapenAddresses,
  refusesQueries,
  SourceError,
  secretKeysOf,
  splitSecrets,
} from "@mixto/connectors";
import {
  type Actor,
  type AgentOutputLevel,
  type AgentSummaryRule,
  AppError,
  assertCan,
  isAppError,
  isUuid,
  type Logger,
  type SecretBox,
} from "@mixto/core";
import {
  CONNECTION_NAME_MAX_LENGTH,
  connection,
  type Database,
  type DatabaseExecutor,
  dataset,
  fileUpload,
  findActor,
  materialization,
  recordAudit,
} from "@mixto/db";
import {
  type FileStore,
  MATERIALIZATION_STALE_LOAD_MS,
  type MaterializationStore,
} from "@mixto/platform";
import { and, asc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { ConnectionTestReport } from "@/lib/connector-form";
import type { ConnectionTestGuard } from "./connection-test-limit";
import {
  type ConnectionProblem,
  type OpenedConfig,
  openStoredConfig,
  replaceSecrets,
  storedPlain,
  storedSecretFields,
} from "./connection-vault";
import { isUniqueViolation } from "./db-errors";
import { removeConnectionFiles } from "./files";

export type { ConnectionProblem } from "./connection-vault";

/** Cuánto puede durar una prueba de conexión antes de cortarse. */
export const CONNECTION_TEST_TIMEOUT_MS = 30_000;

export interface ConnectionDeps {
  db: Database;
  /** La caja de los secretos guardados (`getSecretBox`). */
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  logger: Logger;
  /**
   * Dónde viven los archivos subidos y las filas copiadas de fuentes sin SQL. Hacen falta para
   * borrar una conexión que los tiene: se quitan antes que ella.
   */
  files?: FileStore;
  store?: MaterializationStore;
  /** Plazo de una prueba de conexión. Sin él, `CONNECTION_TEST_TIMEOUT_MS`. */
  testTimeoutMs?: number;
}

/**
 * Lo que piden las pruebas de conexión, crear una y cambiarla: lo de siempre y el límite de
 * pruebas (ADR 0125 y 0244). El límite es obligatorio: olvidarlo sería abrir la red hacia la
 * fuente sin tope.
 */
export interface ConnectionTestDeps extends ConnectionDeps {
  testGuard: ConnectionTestGuard;
}

export interface ConnectionSummary {
  id: string;
  name: string;
  connectorId: string;
  /** El conector está instalado. Si no, la conexión no se puede probar ni usar. */
  installed: boolean;
  /** Los campos que tienen un secreto guardado. Nunca su valor. */
  storedSecrets: string[];
  lastTest: { at: Date; ok: boolean } | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Lo que una conexión baja de los límites de la instalación (tarea 11 de F1). Cada uno, vacío,
 * deja el techo de la instalación; nunca lo sube.
 */
export interface ConnectionQueryLimits {
  maxRows: number | null;
  /** Segundos de una consulta que espera la respuesta. */
  timeoutSeconds: number | null;
  maxResultMb: number | null;
  maxReadGb: number | null;
  /** Consultas a la vez contra esta conexión, entre todas las instancias. */
  maxConcurrent: number | null;
  /**
   * Desde cuántos megabytes leídos (estimados) el motor pide confirmar antes de ejecutar. No es
   * un límite: con la confirmación, la consulta corre. Vacío: no pide (ADR 0090).
   */
  confirmReadMb: number | null;
}

export interface ConnectionDetail extends ConnectionSummary {
  /** La versión de lo guardado que tiene la conexión. */
  settingsVersion: number;
  queryLimits: ConnectionQueryLimits;
  /** Qué recibe un agente de sus datos (ADR 0271). `null`: lo que fija la instalación. */
  agentOutput: AgentOutputLevel | null;
  /** Con «solo cifras resumidas», qué cuenta como resumida. */
  agentSummary: AgentSummaryRule;
  /**
   * Los datos legibles, en la versión de hoy del conector. Si no se pudieron leer (`problem`),
   * los guardados tal cual.
   */
  config: FieldValues;
  problem: ConnectionProblem | null;
}

interface Target {
  workspaceId: string;
  connectionId: string;
}

export interface NewConnection {
  workspaceId: string;
  name: string;
  connectorId: string;
  /** Los valores de los campos del conector, secretos incluidos. */
  config: Readonly<Record<string, unknown>>;
}

export interface ConnectionChange extends Target {
  name?: string;
  /**
   * Los valores de los campos que no son secretos, completos, y los secretos que se cambian. Un
   * secreto que falta o viene vacío conserva el guardado, mientras los demás datos queden
   * iguales a los guardados. Si alguno cambia, cada secreto guardado se escribe de nuevo o se
   * borra con `clearSecrets`; si no, falla con `secrets_required` y nombra los que faltan.
   */
  config?: Readonly<Record<string, unknown>>;
  /** Secretos optativos que se borran. */
  clearSecrets?: readonly string[];
  /** Los límites que se cambian; `null` quita el de la conexión. Los que faltan no cambian. */
  queryLimits?: { [K in keyof ConnectionQueryLimits]?: ConnectionQueryLimits[K] | undefined };
  /** Qué recibe un agente de sus datos; `null` vuelve a lo que fija la instalación. */
  agentOutput?: AgentOutputLevel | null | undefined;
  agentSummary?: AgentSummaryRule | undefined;
}

export interface DraftTest {
  workspaceId: string;
  connectorId: string;
  config: Readonly<Record<string, unknown>>;
  /**
   * Al probar una conexión guardada con otro secreto: los demás secretos guardados completan lo
   * que falte, con la misma regla que al cambiarla (solo si los datos legibles no cambian).
   */
  connectionId?: string;
  /**
   * Con `connectionId`: secretos optativos guardados que la prueba no usa, como si ya se
   * hubieran borrado. Así se prueba lo mismo que se va a guardar con `clearSecrets`.
   */
  clearSecrets?: readonly string[];
  signal?: AbortSignal;
}

type Row = typeof connection.$inferSelect;

const notFound = () => new AppError("not_found", "Connection not found");

function cleanName(name: string): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (trimmed === "") {
    throw new AppError("validation_failed", "The connection needs a name", {
      details: { reason: "invalid_fields", problems: [{ field: "name", problem: "required" }] },
    });
  }
  if (trimmed.length > CONNECTION_NAME_MAX_LENGTH || hasControlCharacters(trimmed)) {
    const problem = hasControlCharacters(trimmed) ? "invalid_characters" : "too_long";
    throw new AppError("validation_failed", "The connection name is not valid", {
      details: { reason: "invalid_fields", problems: [{ field: "name", problem }] },
    });
  }
  return trimmed;
}

function nameTaken(error: unknown): unknown {
  return isUniqueViolation(error, "connection_workspace_name_idx")
    ? new AppError("conflict", "A connection with that name already exists", {
        details: { reason: "name_taken" },
      })
    : error;
}

/** Vuelve a leer a quien pide y comprueba que puede administrar conexiones. */
export async function assertManager(
  db: DatabaseExecutor,
  actor: Actor,
  workspaceId: string,
  connectionId?: string,
): Promise<void> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, "connection.manage", {
    type: "connection",
    workspaceId,
    ...(connectionId === undefined ? {} : { id: connectionId }),
  });
}

/**
 * La conexión del espacio, opcionalmente con candado hasta el fin de la transacción. Una conexión
 * que se está quitando (`deleting_at`, ADR 0056) ya no existe para nadie: da "no encontrada", salvo
 * para quien la termina de quitar (`deleting: "allow"`).
 */
async function findRow(
  db: DatabaseExecutor,
  target: Target,
  lock = false,
  deleting: "hide" | "allow" = "hide",
): Promise<Row> {
  if (!isUuid(target.connectionId)) throw notFound();
  const where = and(
    eq(connection.id, target.connectionId),
    eq(connection.workspaceId, target.workspaceId),
    deleting === "hide" ? isNull(connection.deletingAt) : undefined,
  );
  const [row] = lock
    ? await db.select().from(connection).where(where).for("update")
    : await db.select().from(connection).where(where);
  if (!row) throw notFound();
  return row;
}

function summaryOf(row: Row, installed: boolean, storedSecrets: string[]): ConnectionSummary {
  return {
    id: row.id,
    name: row.name,
    connectorId: row.connectorId,
    installed,
    storedSecrets,
    lastTest:
      row.lastTestedAt !== null && row.lastTestOk !== null
        ? { at: row.lastTestedAt, ok: row.lastTestOk }
        : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function queryLimitsOf(row: Row): ConnectionQueryLimits {
  return {
    maxRows: row.queryMaxRows,
    timeoutSeconds: row.queryTimeoutSeconds,
    maxResultMb: row.queryMaxResultMb,
    maxReadGb: row.queryMaxReadGb,
    maxConcurrent: row.queryMaxConcurrent,
    confirmReadMb: row.queryConfirmReadMb,
  };
}

/** Las columnas de la tabla que cambia un ajuste de límites. */
function queryLimitColumns(change: NonNullable<ConnectionChange["queryLimits"]>) {
  return {
    ...(change.maxRows === undefined ? {} : { queryMaxRows: change.maxRows }),
    ...(change.timeoutSeconds === undefined ? {} : { queryTimeoutSeconds: change.timeoutSeconds }),
    ...(change.maxResultMb === undefined ? {} : { queryMaxResultMb: change.maxResultMb }),
    ...(change.maxReadGb === undefined ? {} : { queryMaxReadGb: change.maxReadGb }),
    ...(change.maxConcurrent === undefined ? {} : { queryMaxConcurrent: change.maxConcurrent }),
    ...(change.confirmReadMb === undefined ? {} : { queryConfirmReadMb: change.confirmReadMb }),
  };
}

/** La conexión como se muestra: datos legibles de hoy, sin un solo secreto. */
async function detailOf(deps: ConnectionDeps, db: DatabaseExecutor, row: Row) {
  const fields = (await storedSecretFields(db, [row.id])).get(row.id) ?? [];
  const installed = deps.registry.get(row.connectorId);
  if (!installed) {
    return {
      ...summaryOf(row, false, fields),
      settingsVersion: row.settingsVersion,
      queryLimits: queryLimitsOf(row),
      agentOutput: row.agentOutput,
      agentSummary: { minRows: row.agentMinRows, extremes: row.agentExtremes },
      config: withoutKeys(storedPlain(row.config), fields),
      problem: "unknown_connector",
    } satisfies ConnectionDetail;
  }
  const opened = await openStoredConfig(db, deps.box, installed, row);
  // Lo que ya estaba guardado legible se muestra tal cual, aunque sea igual a un secreto (un
  // usuario igual a su contraseña): taparlo diría que son iguales y, al guardar de vuelta lo
  // mostrado, dejaría la marca como dato. Lo que armó una conversión sí pasa por el ocultador,
  // por si dejó un secreto en un campo legible.
  const already = new Set(Object.values(storedPlain(row.config)));
  const config: Record<string, FieldValue> = {};
  // An address without the form its field declares is not shown: nobody knows what it carries. The
  // audit log takes its copy from here, so it does not keep it either.
  const legible = legibleOf(installed, opened);
  const hidden = misshapenAddresses(installed.manifest.config.fields, legible);
  const shown = withoutKeys(
    legible,
    hidden.map(({ field }) => field),
  );
  for (const [key, value] of Object.entries(shown)) {
    config[key] =
      typeof value !== "string" || already.has(value) ? value : opened.redactor.text(value);
  }
  return {
    ...summaryOf(row, true, fields),
    settingsVersion: row.settingsVersion,
    queryLimits: queryLimitsOf(row),
    agentOutput: row.agentOutput,
    agentSummary: { minRows: row.agentMinRows, extremes: row.agentExtremes },
    config,
    problem: opened.problem,
  } satisfies ConnectionDetail;
}

/** Los datos legibles de lo guardado: sin los campos secretos de hoy ni los que se guardaron. */
function legibleOf(connector: AnyConnector, opened: OpenedConfig): FieldValues {
  const hidden = [...secretKeysOf(connector.manifest.config.fields), ...opened.stored];
  return withoutKeys(opened.values, hidden);
}

function withoutKeys(values: FieldValues, keys: readonly string[]): FieldValues {
  const hidden = new Set(keys);
  const out: Record<string, FieldValue> = {};
  for (const [key, value] of Object.entries(values)) if (!hidden.has(key)) out[key] = value;
  return out;
}

function encryptedFields(connector: AnyConnector, values: FieldValues): string[] {
  return Object.keys(splitSecrets(connector.manifest, values).secrets).sort();
}

export async function listConnections(
  deps: Pick<ConnectionDeps, "db" | "registry">,
  actor: Actor,
  workspaceId: string,
): Promise<ConnectionSummary[]> {
  await assertManager(deps.db, actor, workspaceId);
  const rows = await deps.db
    .select()
    .from(connection)
    .where(and(eq(connection.workspaceId, workspaceId), isNull(connection.deletingAt)))
    .orderBy(asc(sql`lower(${connection.name})`), asc(connection.id));
  const secrets = await storedSecretFields(
    deps.db,
    rows.map((row) => row.id),
  );
  return rows.map((row) =>
    summaryOf(row, deps.registry.get(row.connectorId) !== undefined, secrets.get(row.id) ?? []),
  );
}

export async function getConnection(
  deps: ConnectionDeps,
  actor: Actor,
  target: Target,
): Promise<ConnectionDetail> {
  await assertManager(deps.db, actor, target.workspaceId, target.connectionId);
  return detailOf(deps, deps.db, await findRow(deps.db, target));
}

export async function createConnection(
  deps: ConnectionTestDeps,
  actor: Actor,
  input: NewConnection,
): Promise<ConnectionDetail> {
  const name = cleanName(input.name);
  // Antes de contar: quien no administra no gasta cupo, ni lo gasta un formulario mal llenado.
  await assertManager(deps.db, actor, input.workspaceId);
  const connector = deps.registry.require(input.connectorId);
  const values = assertTypedValues(connector.manifest.config.fields, input.config);
  // Un conector sin un solo dato de configuración no tiene destino ni clave que probar.
  if (connector.manifest.config.fields.length > 0) {
    await deps.testGuard.admitCreate(actor, { workspaceId: input.workspaceId });
  }
  try {
    return await deps.db.transaction(async (tx) => {
      await assertManager(tx, actor, input.workspaceId);
      const { plain, secrets } = splitSecrets(connector.manifest, values);
      const [row] = await tx
        .insert(connection)
        .values({
          workspaceId: input.workspaceId,
          name,
          connectorId: connector.manifest.id,
          settingsVersion: connector.manifest.settingsVersion,
          config: plain,
          createdBy: actor.userId,
        })
        .returning();
      if (!row) throw new AppError("internal", "The connection was not saved");
      await replaceSecrets(
        tx,
        deps.box,
        { workspaceId: row.workspaceId, connectionId: row.id },
        secrets,
      );
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "connection.created",
        entityType: "connection",
        entityId: row.id,
        after: {
          name,
          connectorId: row.connectorId,
          config: plain,
          encrypted: encryptedFields(connector, values),
        },
      });
      return detailOf(deps, tx, row);
    });
  } catch (error) {
    throw nameTaken(error);
  }
}

function sameValues(a: FieldValues, b: FieldValues): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
  );
}

/**
 * Los valores nuevos de una conexión: los legibles como vienen, y cada secreto, el que se
 * escribió o, si no se escribió, el guardado (salvo que se pida borrarlo).
 *
 * Un secreto guardado se vuelve a usar solo si lo guardado se pudo leer entero y los datos
 * legibles quedan iguales. Si no, cada secreto guardado hay que escribirlo de nuevo o pedir
 * que se borre: ninguno se usa contra otro destino ni se pierde sin que nadie lo pida.
 */
function mergeConfig(
  connector: AnyConnector,
  opened: OpenedConfig,
  input: Readonly<Record<string, unknown>>,
  clear: ReadonlySet<string>,
): { values: FieldValues; changed: string[] } {
  const { fields } = connector.manifest.config;
  const secretKeys = new Set(secretKeysOf(fields));
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) if (!secretKeys.has(key)) merged[key] = value;
  const changed: string[] = [];
  const kept: string[] = [];
  const unwritten: string[] = [];
  for (const key of secretKeys) {
    const typed = Object.hasOwn(input, key) ? input[key] : undefined;
    const stored = Object.hasOwn(opened.values, key) ? opened.values[key] : undefined;
    const isStored = opened.stored.includes(key);
    if (typed !== undefined && typed !== null && typed !== "") {
      merged[key] = typed;
      if (typed !== stored) changed.push(key);
    } else if (clear.has(key)) {
      if (isStored) changed.push(key);
    } else if (opened.problem !== null) {
      if (isStored) unwritten.push(key);
    } else if (stored !== undefined) {
      merged[key] = stored;
      kept.push(key);
    }
  }
  // Lo guardado no se leyó entero: antes que nada, que no quede un secreto sin decidir.
  if (unwritten.length > 0) throw secretsRequired(unwritten);
  const values = assertTypedValues(fields, merged, opened.values);
  const reused = kept.filter((key) => Object.hasOwn(values, key));
  const legible = splitSecrets(connector.manifest, values).plain;
  if (reused.length > 0 && !sameValues(legible, legibleOf(connector, opened))) {
    throw secretsRequired(reused);
  }
  return { values, changed: changed.sort() };
}

function secretsRequired(fields: string[]): AppError {
  return new AppError(
    "validation_failed",
    "The stored secrets must be written again to change these connection settings",
    {
      details: {
        reason: "secrets_required",
        problems: fields.sort().map((field) => ({ field, problem: "required" })),
      },
    },
  );
}

function assertClearable(connector: AnyConnector, clear: readonly string[]): Set<string> {
  const secretKeys = new Set(secretKeysOf(connector.manifest.config.fields));
  const problems = clear
    .filter((key) => !secretKeys.has(key))
    .map((field) => ({ field, problem: "unknown_field" }));
  if (problems.length > 0) {
    throw new AppError("validation_failed", "Only secret fields can be cleared", {
      details: { reason: "invalid_fields", problems },
    });
  }
  return new Set(clear);
}

/**
 * Si el cambio escribe el destino o algún secreto. Se decide por lo que viene escrito y por los
 * datos legibles guardados, nunca comparando un secreto con el guardado: si escribir la clave
 * correcta no contara, con el cupo agotado se sabría cuál es por qué escritura pasa.
 */
function writesAccess(registry: ConnectorRegistry, row: Row, change: ConnectionChange): boolean {
  if ((change.clearSecrets ?? []).length > 0) return true;
  const input = change.config;
  if (input === undefined) return false;
  const connector = registry.get(row.connectorId);
  if (!connector || row.settingsVersion !== connector.manifest.settingsVersion) return true;
  const secretKeys = new Set(secretKeysOf(connector.manifest.config.fields));
  const written = (value: unknown) => value !== undefined && value !== null && value !== "";
  const stored: Readonly<Record<string, unknown>> = storedPlain(row.config);
  return [...new Set([...Object.keys(input), ...Object.keys(stored)])].some((key) => {
    if (secretKeys.has(key)) return written(input[key]);
    if (!written(input[key]) && !written(stored[key])) return false;
    return input[key] !== stored[key];
  });
}

export async function updateConnection(
  deps: ConnectionTestDeps,
  actor: Actor,
  change: ConnectionChange,
): Promise<ConnectionDetail> {
  const name = change.name === undefined ? undefined : cleanName(change.name);
  // Se decide con la fila tomada, y se cuenta sin transacción abierta: la primera vuelta que ve
  // que hay que contar no escribe nada, cuenta y vuelve a empezar. Lo que se escribe es siempre
  // lo que se contó, aunque otra persona cambie la conexión entre medio.
  let admitted = false;
  for (;;) {
    const changed = await applyChange(deps, actor, change, name, admitted);
    if (changed !== null) return changed;
    await deps.testGuard.admitChange(actor, {
      workspaceId: change.workspaceId,
      connectionId: change.connectionId,
    });
    admitted = true;
  }
}

/** Una vuelta de `updateConnection`. `null`: hay que contar antes, y no se escribió nada. */
async function applyChange(
  deps: ConnectionDeps,
  actor: Actor,
  change: ConnectionChange,
  name: string | undefined,
  admitted: boolean,
): Promise<ConnectionDetail | null> {
  try {
    return await deps.db.transaction(async (tx) => {
      await assertManager(tx, actor, change.workspaceId, change.connectionId);
      const row = await findRow(tx, change, true);
      if (!admitted && writesAccess(deps.registry, row, change)) return null;
      const before = await detailOf(deps, tx, row);
      const rewrite = change.config !== undefined || (change.clearSecrets ?? []).length > 0;
      let updated: Row | undefined = row;
      let encryptedChanged: string[] = [];
      if (rewrite) {
        const connector = deps.registry.require(row.connectorId);
        const clear = assertClearable(connector, change.clearSecrets ?? []);
        const opened = await openStoredConfig(tx, deps.box, connector, row);
        if (opened.problem === "newer_version") {
          // Lo escribió una versión más nueva del conector: no se guarda encima (ADR 0022).
          throw new AppError("validation_failed", "The stored connection settings are newer", {
            details: { reason: "newer_version" },
          });
        }
        // Sin datos nuevos se parte de los guardados de verdad, no de los que se muestran.
        const input = change.config ?? legibleOf(connector, opened);
        const merged = mergeConfig(connector, opened, input, clear);
        encryptedChanged = merged.changed;
        const { plain, secrets } = splitSecrets(connector.manifest, merged.values);
        [updated] = await tx
          .update(connection)
          .set({
            ...(name === undefined ? {} : { name }),
            config: plain,
            settingsVersion: connector.manifest.settingsVersion,
          })
          .where(eq(connection.id, row.id))
          .returning();
        await replaceSecrets(tx, deps.box, change, secrets);
      } else if (name !== undefined && name !== row.name) {
        [updated] = await tx
          .update(connection)
          .set({ name })
          .where(eq(connection.id, row.id))
          .returning();
      }
      if (change.queryLimits !== undefined) {
        const columns = queryLimitColumns(change.queryLimits);
        if (Object.keys(columns).length > 0) {
          [updated] = await tx
            .update(connection)
            .set(columns)
            .where(eq(connection.id, row.id))
            .returning();
        }
      }
      const agents = {
        agentOutput: change.agentOutput === undefined ? row.agentOutput : change.agentOutput,
        agentMinRows: change.agentSummary?.minRows ?? row.agentMinRows,
        agentExtremes: change.agentSummary?.extremes ?? row.agentExtremes,
      };
      if (
        agents.agentOutput !== row.agentOutput ||
        agents.agentMinRows !== row.agentMinRows ||
        agents.agentExtremes !== row.agentExtremes
      ) {
        [updated] = await tx
          .update(connection)
          .set(agents)
          .where(eq(connection.id, row.id))
          .returning();
      }
      if (!updated) throw notFound();
      const after = await detailOf(deps, tx, updated);
      if (updated !== row) {
        await recordAudit(tx, {
          workspaceId: row.workspaceId,
          actorId: actor.userId,
          action: "connection.updated",
          entityType: "connection",
          entityId: row.id,
          before: {
            name: before.name,
            config: before.config,
            encrypted: before.storedSecrets,
            queryLimits: before.queryLimits,
            agentOutput: before.agentOutput,
            agentSummary: before.agentSummary,
          },
          after: {
            name: after.name,
            config: after.config,
            queryLimits: after.queryLimits,
            agentOutput: after.agentOutput,
            agentSummary: after.agentSummary,
            encrypted: after.storedSecrets,
            encryptedChanged,
          },
        });
      }
      return after;
    });
  } catch (error) {
    throw nameTaken(error);
  }
}

/**
 * Comprueba que la conexión se puede empezar a borrar: ningún dataset la usa y ninguna de sus
 * tablas se está cargando. Corre con la fila de la conexión tomada (`for update`): un dataset que
 * se esté creando sobre ella espera, y uno que ya entró se cuenta aquí.
 */
async function assertDeletable(tx: DatabaseExecutor, row: Row, now: Date): Promise<void> {
  // Una conexión con datasets no se borra: primero se mueven a otra o se borran (ADR 0028).
  const [used] = await tx
    .select({ datasets: sql<number>`count(*)::int` })
    .from(dataset)
    .where(eq(dataset.connectionId, row.id));
  if (used && used.datasets > 0) throw connectionInUse(used.datasets);
  // Una carga en curso escribiría en una tabla que ya no tendría dueña.
  const [loading] = await tx
    .select({ tables: sql<number>`count(*)::int` })
    .from(materialization)
    .where(
      and(
        eq(materialization.connectionId, row.id),
        eq(materialization.status, "loading"),
        gt(materialization.loadStartedAt, new Date(now.getTime() - MATERIALIZATION_STALE_LOAD_MS)),
      ),
    );
  if (loading && loading.tables > 0) {
    throw new AppError("conflict", "A table of this connection is being loaded", {
      details: { reason: "loading" },
    });
  }
}

/** Cuánto le queda a una conexión en el almacén: sus tablas y sus archivos subidos. */
async function leftovers(db: DatabaseExecutor, connectionId: string): Promise<number> {
  const [tables] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(materialization)
    .where(eq(materialization.connectionId, connectionId));
  const [uploads] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(fileUpload)
    .where(eq(fileUpload.connectionId, connectionId));
  return (tables?.n ?? 0) + (uploads?.n ?? 0);
}

type DeletionDeps = Pick<ConnectionDeps, "db" | "registry"> &
  Partial<Pick<ConnectionDeps, "files" | "store" | "logger">>;

/**
 * Si la conexión puede tener su lugar en el almacén de materialización (su esquema y su rol, ADR
 * 0064): la de un conector que no es de la familia SQL, o la de uno que ya no está instalado, del
 * que no se sabe. Ese lugar se quita al borrarla aunque no le quede ninguna tabla: abrir una sesión
 * lo prepara sin cargar nada.
 */
function mayLiveInStore(registry: ConnectorRegistry, connectorId: string): boolean {
  const connector = registry.get(connectorId);
  return connector === undefined || connector.manifest.family !== "sql";
}

function cannotRemoveHere(): AppError {
  return new AppError("internal", "The files of this connection cannot be removed here");
}

/**
 * El aislamiento de las dos transacciones del borrado (la marca y la fila). Se fija aquí y no se
 * deja al valor por defecto de la sesión: revisar con la fila tomada solo sirve si lo que se cuenta
 * después de esperar el candado es lo que hay en ese momento. Con una foto anterior (REPEATABLE READ
 * o SERIALIZABLE, si la instalación los pone por defecto en su base o en su rol), un dataset
 * confirmado mientras se esperaba no se vería, y la conexión se marcaría con el dataset ya creado.
 */
const DELETION_TX = { isolationLevel: "read committed" } as const;

/**
 * Borra una conexión sin dejar nunca una conexión o un dataset sin sus datos (ADR
 * 0056). En tres tiempos, y ninguno habla con el almacén dentro de una transacción:
 *
 * 1. **Marca** (transacción corta, con la fila de la conexión tomada): revisa que ningún dataset
 *    la usa ni se está cargando una tabla, y la marca "en borrado". Desde que esa transacción
 *    termina, la base rechaza un dataset, una subida o una tabla nuevos sobre ella; y la conexión
 *    deja de verse y de usarse. Revisar y marcar son una sola cosa: un dataset que se cuele entre
 *    medio no existe.
 * 2. **Datos** (sin transacción): quita sus tablas y sus archivos y, si puede tener uno, su lugar
 *    en el almacén: su esquema y su rol (ADR 0064). Se puede repetir.
 * 3. **Fila** (transacción corta): comprueba que no queda nada y borra la conexión con su
 *    auditoría.
 *
 * Si el proceso se cae en el tiempo 2, la conexión queda marcada y la cola la termina
 * (`sweepDeletingConnections`); pedir el borrado otra vez también. Borrar una conexión que ya se
 * terminó de borrar da "no encontrada", como cualquier conexión que no existe.
 */
export async function deleteConnection(
  deps: DeletionDeps,
  actor: Actor,
  target: Target,
): Promise<void> {
  const now = new Date();
  const marked = await deps.db.transaction(async (tx) => {
    await assertManager(tx, actor, target.workspaceId, target.connectionId);
    const row = await findRow(tx, target, true, "allow");
    // Una pasada anterior ya la marcó (y se cortó): no hay nada que revisar, solo terminar.
    if (row.deletingAt !== null) return row;
    await assertDeletable(tx, row, now);
    // Lo que se quita del almacén se quita después, sin transacción: sin con qué quitarlo, ni
    // siquiera se marca.
    if (mayLiveInStore(deps.registry, row.connectorId) && !deps.store) throw cannotRemoveHere();
    if ((await leftovers(tx, row.id)) > 0 && (!deps.files || !deps.store || !deps.logger)) {
      throw cannotRemoveHere();
    }
    const [updated] = await tx
      .update(connection)
      .set({ deletingAt: now, deletingBy: actor.userId })
      .where(eq(connection.id, row.id))
      .returning();
    // Sus subidas dejan de aceptar trozos, vistas previas y cargas: están en descarte.
    await tx
      .update(fileUpload)
      .set({ discardingAt: now })
      .where(and(eq(fileUpload.connectionId, row.id), isNull(fileUpload.discardingAt)));
    return updated ?? row;
  }, DELETION_TX);
  await finishDeletion(deps, marked);
}

/**
 * Los tiempos 2 y 3 del borrado, para una conexión ya marcada. Quien la llama puede ser la
 * persona que pidió el borrado o la cola. Repetirlo no es un error.
 */
async function finishDeletion(deps: DeletionDeps, row: Row): Promise<void> {
  if ((await leftovers(deps.db, row.id)) > 0) {
    if (!deps.files || !deps.store || !deps.logger) throw cannotRemoveHere();
    await removeConnectionFiles(
      { db: deps.db, files: deps.files, store: deps.store, logger: deps.logger },
      { workspaceId: row.workspaceId, connectionId: row.id, actorId: row.deletingBy },
    );
  }
  if (mayLiveInStore(deps.registry, row.connectorId)) {
    if (!deps.store) throw cannotRemoveHere();
    // Su esquema y su rol, con lo que todavía quede adentro (ADR 0064). Se puede repetir, y
    // desde aquí nada los vuelve a crear: si el proceso se cae antes de borrar la fila, la cola
    // pasa de nuevo por aquí.
    await deps.store.dropConnection({ workspaceId: row.workspaceId, connectionId: row.id });
  }
  await deps.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(connection)
      .where(and(eq(connection.id, row.id), eq(connection.workspaceId, row.workspaceId)))
      .for("update");
    // Otra pasada ya la terminó.
    if (!current || current.deletingAt === null) return;
    // Nada nuevo puede haberse colgado de ella (lo impide la base), pero otra pasada puede estar
    // quitando todavía una subida o una tabla: no se borra una conexión con datos que nadie
    // volvería a quitar. La otra pasada, o la cola, termina el trabajo.
    if ((await leftovers(tx, current.id)) > 0) throw inProgress();
    // Sus secretos se van con ella (borrado en cascada).
    await tx.delete(connection).where(eq(connection.id, current.id));
    await recordAudit(tx, {
      workspaceId: current.workspaceId,
      actorId: current.deletingBy,
      action: "connection.deleted",
      entityType: "connection",
      entityId: current.id,
      before: { name: current.name, connectorId: current.connectorId },
      after: null,
    });
  }, DELETION_TX);
}

/** Otra pasada del borrado sigue quitando datos de la conexión: no es una falla, se termina sola. */
function inProgress(): AppError {
  return new AppError("conflict", "The connection is still being removed", {
    details: { reason: "in_progress" },
  });
}

/** Cuántas conexiones en borrado termina la cola en cada vuelta. */
export const CONNECTION_DELETE_BATCH = 20;

export interface DeletionSweep {
  /** Las que quedaron borradas del todo. */
  finished: number;
  /** Las que otra pasada estaba quitando a la vez: la vuelta siguiente las mira de nuevo. */
  busy: number;
  /** Las que fallaron: siguen marcadas y la vuelta siguiente las intenta otra vez. */
  failed: number;
}

/**
 * La cola termina el borrado de las conexiones que quedaron "en borrado" (el proceso se cayó, o el
 * almacén falló). Va por turnos: la que lleva más sin intentarse pasa primero, y se anota el
 * intento antes de empezar, así una que siempre falla no tapa a las demás. Cada una se termina
 * sola: la falla de una no corta el recorrido.
 */
export async function sweepDeletingConnections(
  deps: DeletionDeps & { logger: Logger },
  options: { now?: Date; signal?: AbortSignal; limit?: number } = {},
): Promise<DeletionSweep> {
  const now = options.now ?? new Date();
  const due = await deps.db
    .select()
    .from(connection)
    .where(isNotNull(connection.deletingAt))
    .orderBy(
      sql`${connection.deletionTriedAt} asc nulls first`,
      asc(connection.deletingAt),
      asc(connection.id),
    )
    .limit(options.limit ?? CONNECTION_DELETE_BATCH);
  const result: DeletionSweep = { finished: 0, busy: 0, failed: 0 };
  for (const row of due) {
    if (options.signal?.aborted) break;
    try {
      await deps.db
        .update(connection)
        .set({ deletionTriedAt: now })
        .where(eq(connection.id, row.id));
      await finishDeletion(deps, row);
      result.finished += 1;
    } catch (error) {
      if (isAppError(error) && error.details.reason === "in_progress") {
        result.busy += 1;
        continue;
      }
      result.failed += 1;
      deps.logger.error("connection.delete_failed", {
        connectionId: row.id,
        workspaceId: row.workspaceId,
        error,
      });
    }
  }
  return result;
}

/** `datasets` es cuántos la usan, o `null` si no se alcanzó a contar. */
function connectionInUse(datasets: number | null): AppError {
  return new AppError("conflict", "The connection is used by datasets", {
    details: { reason: "in_use", datasets },
  });
}

/**
 * Corre la prueba con su plazo. El plazo se cumple aunque el conector no mire la señal: al
 * vencer, o si quien pidió la prueba la cancela, se deja de esperar al conector.
 */
async function runTest(
  deps: ConnectionDeps,
  installed: AnyConnector,
  values: FieldValues,
  bindings: Record<string, string>,
  given: AbortSignal | undefined,
  /** Los secretos guardados que se abrieron para esta prueba (`OpenedConfig.secrets`). */
  known: readonly string[] = [],
): Promise<ConnectionTestReport> {
  const timeout = AbortSignal.timeout(deps.testTimeoutMs ?? CONNECTION_TEST_TIMEOUT_MS);
  const signal = given === undefined ? timeout : AbortSignal.any([given, timeout]);
  // Si venció el plazo, es un error de la fuente de clase `timeout`. Si canceló quien pidió la
  // prueba, sale su propio motivo.
  const stopped = (): unknown =>
    timeout.aborted
      ? new SourceError("timeout", "The connection test took too long")
      : (given?.reason ?? new DOMException("The connection test was cancelled", "AbortError"));
  if (signal.aborted) throw stopped();
  const test = guardConnector(installed, known).test(values, {
    signal,
    network: deps.network,
    log: deps.logger.child({ connector: installed.manifest.id, ...bindings }),
  });
  let onAbort = () => {};
  const gaveUp = new Promise<never>((_, reject) => {
    onAbort = () => reject(stopped());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const report = await Promise.race([test, gaveUp]);
    return refusesQueries(installed.manifest, report)
      ? { ...report, queriesRefused: true }
      : report;
  } finally {
    signal.removeEventListener("abort", onAbort);
    // Si se dejó de esperar, lo que el conector diga después ya no le importa a nadie.
    test.catch(() => {});
  }
}

/**
 * Prueba una conexión guardada y anota el resultado. El diagnóstico trae el mensaje original de
 * la fuente en cada paso que falló: es para quien administra la conexión.
 */
export async function testConnection(
  deps: ConnectionTestDeps,
  actor: Actor,
  target: Target & { signal?: AbortSignal },
): Promise<ConnectionTestReport> {
  await assertManager(deps.db, actor, target.workspaceId, target.connectionId);
  // Primero que la conexión sea de este espacio: sus llaves del límite llevan su número, y una
  // persona de otro espacio no puede gastar el cupo de una conexión ajena escribiendo su número.
  const row = await findRow(deps.db, target);
  // Antes de abrir sus secretos o tocar la fuente (ADR 0125). Un rechazo no deja fila
  // `connection.tested` ni cambia la fecha de la última prueba: no se probó nada.
  await deps.testGuard.admitSaved(actor, { workspaceId: row.workspaceId, connectionId: row.id });
  const installed = deps.registry.require(row.connectorId);
  const opened = await openStoredConfig(deps.db, deps.box, installed, row);
  if (opened.problem !== null) {
    throw new AppError("validation_failed", "The stored connection settings cannot be read", {
      details: { reason: opened.problem },
    });
  }
  // Probar no es cambiar: la hora del último cambio queda como estaba.
  // Cada prueba deja su fila en la auditoría, con el resultado y nada más (ADR 0043).
  const record = (ok: boolean) =>
    deps.db.transaction(async (tx) => {
      await tx
        .update(connection)
        .set({ lastTestedAt: new Date(), lastTestOk: ok, updatedAt: sql`${connection.updatedAt}` })
        .where(eq(connection.id, row.id));
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "connection.tested",
        entityType: "connection",
        entityId: row.id,
        after: { ok },
      });
    });
  let report: ConnectionTestReport;
  try {
    report = await runTest(
      deps,
      installed,
      opened.values,
      { connection: row.id },
      target.signal,
      opened.secrets,
    );
  } catch (error) {
    await record(false);
    throw error;
  }
  // Llegar a la fuente no basta: si con esa credencial no se va a consultar, no funcionó.
  await record(report.ok && report.queriesRefused !== true);
  return report;
}

/**
 * Prueba datos que todavía no se guardan: los de una conexión nueva, o una guardada con otro
 * secreto (los demás guardados completan lo que no se escribió). No anota nada: por eso un
 * secreto guardado nunca se prueba aquí contra datos legibles distintos de los guardados.
 */
export async function testConnectionDraft(
  deps: ConnectionTestDeps,
  actor: Actor,
  draft: DraftTest,
): Promise<ConnectionTestReport> {
  await assertManager(deps.db, actor, draft.workspaceId, draft.connectionId);
  // Antes de resolver nada ni abrir la red: es el camino de sondeo (ADR 0125).
  await deps.testGuard.admitDraft(actor, draft);
  const installed = deps.registry.require(draft.connectorId);
  let values: FieldValues;
  let known: readonly string[] = [];
  const clear = assertClearable(installed, draft.clearSecrets ?? []);
  if (draft.connectionId === undefined) {
    values = assertTypedValues(installed.manifest.config.fields, draft.config);
  } else {
    const row = await findRow(deps.db, {
      workspaceId: draft.workspaceId,
      connectionId: draft.connectionId,
    });
    if (row.connectorId !== installed.manifest.id) {
      throw new AppError("validation_failed", "The connection uses another connector", {
        details: { reason: "other_connector" },
      });
    }
    const opened = await openStoredConfig(deps.db, deps.box, installed, row);
    values = mergeConfig(installed, opened, draft.config, clear).values;
    known = opened.secrets;
  }
  return runTest(deps, installed, values, {}, draft.signal, known);
}
