/**
 * Cargar al almacén un recurso de un conector que no es de SQL ni recibe archivos (la API, tarea 28
 * de F1, ADR 0091), verlo antes de cargarlo y refrescarlo a mano. Del lado de la app, igual que
 * `files.ts` lo hace con un archivo subido: el conector lee las filas, la app las pasa al
 * almacén de materialización (`materialize`, ADR 0033) y lleva la cuenta. Nada de aquí sabe de
 * qué conector es el recurso: qué campos tiene lo dice su manifiesto, y qué se lee, sus opciones.
 *
 * El camino de un recurso:
 * 1. `previewResource`: las columnas con el tipo que infiere el conector y las primeras filas,
 *    con las opciones que dio la persona.
 * 2. `loadResource`: la persona confirma el nombre de la tabla, las opciones y los tipos, y las
 *    filas pasan de la fuente al almacén. La fila de la cuenta anota cómo se leyó
 *    (`materialization.resource_load`, documento `resource-load`).
 * 3. `refreshResource`: lo mismo con lo anotado, a mano. Una tabla que ya existe se reemplaza de
 *    una vez (quien consulta ve la anterior o la nueva, nunca una a medias) y, si la lectura
 *    falla en cualquier punto, la anterior queda entera, con sus columnas, su hora y su origen.
 * 4. `listResourceTables`: las tablas de la conexión y cómo se leyó cada una.
 *
 * Todo pide `connection.manage` y, además, ver todo lo que hay en el almacén
 * (`assertFullConnectionAccess`, ADR 0032): administrar conexiones no exime de las políticas de
 * acceso. La vista previa devuelve filas; cargar y refrescar las copian a una tabla que un
 * dataset con política puede estar leyendo, y su error dice qué trajo la fuente. Lo que se
 * consulta después pasa por el motor (`runQuery`) y su decisión de acceso, sin nada propio.
 *
 * Todo lo que va a la fuente tiene plazo propio (`RESOURCE_PREVIEW_TIMEOUT_MS` la vista previa,
 * `MATERIALIZATION_MAX_LOAD_MS` una carga, desde que abre la fuente). El plazo no depende de que
 * alguien corte la petición ni de que el conector haga caso de la cancelación: al cumplirse se
 * deja de esperar, y lo que el conector entregue tarde se cierra (revisión, ADR 0091).
 */
import {
  assertFieldValues,
  type CommonType,
  type ConnectorNetwork,
  type ConnectorRegistry,
  type ConnectorSession,
  type FieldValues,
  type ResultCursor,
  type Row,
  readStoredResourceOptions,
  SourceError,
} from "@mixto/connectors";
import {
  type Actor,
  AppError,
  isUuid,
  type Logger,
  type ResourceLoad,
  resourceLoadDocument,
  type SecretBox,
} from "@mixto/core";
import { type Database, materialization } from "@mixto/db";
import {
  MATERIALIZATION_MAX_LOAD_MS,
  type MaterializationStore,
  materialize,
} from "@mixto/platform";
import { CLOSE_GRACE_MS, closeWithin } from "@mixto/query";
import { and, eq } from "drizzle-orm";
import { openConnectionSession } from "./connection-vault";
import { readsByOptions } from "./connector-form";
import { assertFullConnectionAccess } from "./data-access";
import { isConnectionDeleting } from "./db-errors";
import {
  assertManager,
  checkFileTable,
  checkOverrides,
  clipForPreview,
  dropEmptyFailure,
  LOAD_BATCH_ROWS,
  type LoadedTable,
  type LoadProgress,
  loadTargetOf,
  PREVIEW_ROWS,
  storeSourceOf,
  tablesOf,
} from "./files";

export interface ResourceDeps {
  db: Database;
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  logger: Logger;
  store: MaterializationStore;
  limits: {
    /** Las filas más que puede tener una tabla cargada (`MATERIALIZATION_MAX_ROWS`). */
    maxRows: number;
    /**
     * Lo más que una carga lee de la fuente, en bytes. Es el techo de un archivo
     * (`UPLOAD_MAX_MB`): una fuente que no ejecuta consultas no cobra por lectura, y lo que se
     * copia al almacén pesa lo mismo que un archivo con las mismas filas (ADR 0091).
     */
    maxBytesRead: number;
  };
  /** Los plazos de lo que va a la fuente. Sin ellos, los de siempre. Para las pruebas. */
  timeouts?: {
    /** Plazo de la vista previa. Sin él, `RESOURCE_PREVIEW_TIMEOUT_MS`. */
    previewMs?: number;
    /** Plazo de una carga entera, desde que abre la fuente. Sin él, `MATERIALIZATION_MAX_LOAD_MS`. */
    loadMs?: number;
    /**
     * El reloj del plazo: llama a `fire` cuando pasan `ms` y devuelve cómo soltarlo. Sin él, el
     * del sistema. Una prueba pone el suyo para vencer el plazo en el momento que quiere probar,
     * sin competir contra milisegundos.
     */
    after?: (ms: number, fire: () => void) => () => void;
  };
  now?: () => Date;
}

/**
 * Lo más que tarda una vista previa: abrir la fuente y leer su primera página. Es una pantalla
 * que espera, no una carga: el mismo plazo que leer el catálogo de una fuente.
 */
export const RESOURCE_PREVIEW_TIMEOUT_MS = 60_000;

/**
 * La señal de una lectura con plazo: se corta al cumplirse `ms` (con un error de la fuente de
 * clase `timeout`) o cuando corta quien pidió, lo que pase primero. `stop` suelta el reloj.
 */
function deadlineOf(
  given: AbortSignal | undefined,
  ms: number,
  after: (ms: number, fire: () => void) => () => void = systemClock,
) {
  const deadline = new AbortController();
  const stop = after(Math.max(1, Math.floor(ms)), () =>
    deadline.abort(new SourceError("timeout", "The read took longer than allowed")),
  );
  return {
    signal: given === undefined ? deadline.signal : AbortSignal.any([given, deadline.signal]),
    stop,
  };
}

/** El reloj del sistema. No retiene el proceso: un plazo pendiente no impide que termine. */
function systemClock(ms: number, fire: () => void): () => void {
  const timer = setTimeout(fire, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * Espera algo del conector sin pasar de la señal. Si la señal se corta antes, falla con su motivo
 * sin esperar al conector (puede no contestar nunca), y lo que llegue después se suelta con
 * `late`: una sesión o un resultado que nadie va a usar se cierra.
 */
async function untilCut<T>(
  signal: AbortSignal,
  start: () => Promise<T>,
  late: (value: T) => void,
): Promise<T> {
  signal.throwIfAborted();
  const work = start();
  let onAbort = () => {};
  const cut = new Promise<never>((_, reject) => {
    onAbort = () => {
      work.then(late, () => {});
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, cut]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Cierra sin esperar lo que el conector entregó cuando ya nadie lo esperaba. */
const closeLate = (target: { close(): Promise<void> }) => {
  void closeWithin(target, CLOSE_GRACE_MS);
};

interface Target {
  workspaceId: string;
  connectionId: string;
}

export interface ResourcePreview {
  columns: { name: string; type: CommonType }[];
  rows: Row[];
  /** Las opciones con que se leyó, con sus valores por defecto. */
  options: FieldValues;
}

export interface ResourceOverview {
  tables: LoadedTable[];
  limits: { maxRows: number; maxBytesRead: number };
}

/**
 * La conexión del espacio, si su conector define sus recursos con opciones (ni SQL, ni archivos,
 * ni catálogo: `readsByOptions`).
 */
async function resourceSourceOf(deps: Pick<ResourceDeps, "db" | "registry">, target: Target) {
  const { connectorId, manifest } = await storeSourceOf(deps, target);
  if (manifest.family === "sql" || !readsByOptions(manifest)) {
    throw new AppError("validation_failed", "This connection does not load resources", {
      details: { reason: "not_a_resource_source" },
    });
  }
  return { connectorId, manifest, fields: manifest.resource.fields };
}

/**
 * Abre una sesión del conector de la conexión, sin esperar más allá de la señal de quien llama.
 * Una sesión que llega después del corte se cierra.
 */
function openSource(deps: ResourceDeps, target: Target, signal: AbortSignal) {
  return untilCut(
    signal,
    () =>
      openConnectionSession(
        { ...deps, log: deps.logger },
        { workspaceId: target.workspaceId, connectionId: target.connectionId, signal },
      ),
    ({ session }) => closeLate(session),
  );
}

/**
 * Lo que el conector lee de un recurso, con las opciones ya revisadas contra sus campos. Abrir la
 * lectura pide la primera página: tampoco se espera más allá de la señal, y un resultado que
 * llega después del corte se cierra.
 */
async function readOf(
  session: ConnectorSession,
  request: {
    options: FieldValues;
    typeOverrides: Readonly<Record<string, CommonType>>;
    maxRows: number;
    maxBatchRows: number;
    maxBytesRead: number;
    /** El plazo de la lectura entera, que la señal hace cumplir. */
    timeoutMs: number;
    signal: AbortSignal;
  },
): Promise<ResultCursor> {
  return untilCut(
    request.signal,
    async () => {
      if (!session.read) {
        throw new AppError("internal", "The connector of this connection does not read resources");
      }
      return session.read(
        {
          options: request.options,
          typeOverrides: request.typeOverrides,
          limits: {
            maxRows: request.maxRows,
            maxBatchRows: request.maxBatchRows,
            maxBytesRead: request.maxBytesRead,
            timeoutMs: request.timeoutMs,
          },
        },
        { signal: request.signal },
      );
    },
    closeLate,
  );
}

// ── Ver antes de cargar ────────────────────────────────────────────────────────────────

/**
 * Lo que saldría al cargar el recurso con estas opciones: las columnas con su tipo y las primeras
 * filas, con los valores muy largos recortados. Pide a la fuente una sola vez lo que hace falta
 * para la primera página.
 */
export async function previewResource(
  deps: ResourceDeps,
  actor: Actor,
  input: Target & { options: unknown; signal?: AbortSignal },
): Promise<ResourcePreview> {
  const current = await assertManager(deps.db, actor, input);
  await assertFullConnectionAccess(deps.db, current, input);
  const source = await resourceSourceOf(deps, input);
  const options = assertFieldValues(source.fields, input.options ?? {});
  // Una fuente que no termina de responder no deja la vista previa esperando sin fin.
  const timeoutMs = deps.timeouts?.previewMs ?? RESOURCE_PREVIEW_TIMEOUT_MS;
  const { signal, stop } = deadlineOf(input.signal, timeoutMs, deps.timeouts?.after);
  let session: ConnectorSession | undefined;
  let cursor: ResultCursor | undefined;
  try {
    ({ session } = await openSource(deps, input, signal));
    cursor = await readOf(session, {
      options,
      typeOverrides: {},
      maxRows: PREVIEW_ROWS,
      maxBatchRows: PREVIEW_ROWS,
      maxBytesRead: deps.limits.maxBytesRead,
      timeoutMs,
      signal,
    });
    const reading = cursor;
    const nextBatch = () =>
      untilCut(
        signal,
        () => reading.next(),
        () => {},
      );
    const rows: Row[] = [];
    for (
      let batch = await nextBatch();
      batch !== null && rows.length < PREVIEW_ROWS;
      batch = await nextBatch()
    ) {
      // Es una muestra: un valor de un mega se recorta, no viaja entero al navegador.
      for (const values of batch) rows.push(values.map(clipForPreview));
    }
    return {
      columns: cursor.columns.map((column) => ({ name: column.name, type: column.type })),
      rows: rows.slice(0, PREVIEW_ROWS),
      options,
    };
  } finally {
    stop();
    if (cursor) await closeWithin(cursor, CLOSE_GRACE_MS);
    if (session) await closeWithin(session, CLOSE_GRACE_MS);
  }
}

// ── Cargar y refrescar ─────────────────────────────────────────────────────────────────

export interface LoadResourceRequest extends Target {
  table: unknown;
  options: unknown;
  /** El tipo que la persona confirmó para cada columna. Las que no se nombran se infieren. */
  typeOverrides: unknown;
  /**
   * El id de la tabla que esta carga reemplaza ("Cambiar y cargar de nuevo", o lo que la persona
   * confirmó al chocar el nombre). Sin él la carga es de una tabla nueva, y si el nombre ya es de
   * una tabla cargada no sigue (`loadTargetOf`).
   */
  replaces?: unknown;
  signal?: AbortSignal;
  onProgress?: (progress: LoadProgress) => void;
}

export interface RefreshResourceRequest extends Target {
  materializationId: string;
  signal?: AbortSignal;
  onProgress?: (progress: LoadProgress) => void;
}

/**
 * Carga el recurso en la tabla que se eligió. Una tabla que ya existía se reemplaza solo si la
 * petición dice cuál (`replaces`); si no, la carga no sigue (`table_exists`) y no se le pide nada
 * a la fuente. Al reemplazarla lo hace de una vez: quien consulta ve la anterior o la nueva, nunca
 * una a medias. Si la carga falla, la anterior queda (también su origen: vuelve a poder
 * refrescarse como estaba). Devuelve la tabla como quedó.
 */
export async function loadResource(
  deps: ResourceDeps,
  actor: Actor,
  input: LoadResourceRequest,
): Promise<LoadedTable> {
  const current = await assertManager(deps.db, actor, input);
  // Cargar copia filas de la fuente a una tabla que un dataset con política puede estar leyendo.
  await assertFullConnectionAccess(deps.db, current, input);
  const source = await resourceSourceOf(deps, input);
  const table = checkFileTable(input.table);
  const options = assertFieldValues(source.fields, input.options ?? {});
  const typeOverrides = checkOverrides(input.typeOverrides);
  // Una tabla que ya existe no se reemplaza por coincidir en el nombre: la petición dice cuál.
  const claim = await loadTargetOf(
    deps,
    { workspaceId: input.workspaceId, connectionId: input.connectionId },
    table,
    input.replaces,
  );
  return await copyResource(deps, current, {
    target: input,
    table,
    options,
    typeOverrides,
    settingsVersion: source.manifest.settingsVersion,
    claim,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
  });
}

/**
 * Vuelve a cargar una tabla con las opciones y los tipos con que se cargó, a mano. No acepta
 * opciones nuevas: cambiarlas es cargar de nuevo (`loadResource`). Si lo anotado ya no se puede
 * leer (una versión del conector que no lo entiende) o la tabla no viene de un recurso, no se
 * pide nada a la fuente.
 */
export async function refreshResource(
  deps: ResourceDeps,
  actor: Actor,
  input: RefreshResourceRequest,
): Promise<LoadedTable> {
  const current = await assertManager(deps.db, actor, input);
  await assertFullConnectionAccess(deps.db, current, input);
  const source = await resourceSourceOf(deps, input);
  if (!isUuid(input.materializationId)) throw new AppError("not_found", "Table not found");
  const [row] = await deps.db
    .select()
    .from(materialization)
    .where(
      and(
        eq(materialization.id, input.materializationId),
        eq(materialization.workspaceId, input.workspaceId),
        eq(materialization.connectionId, input.connectionId),
      ),
    );
  if (!row) throw new AppError("not_found", "Table not found");
  if (row.resourceLoad === null) {
    throw new AppError("validation_failed", "This table was not loaded from a resource", {
      details: { reason: "not_refreshable" },
    });
  }
  let stored: ResourceLoad;
  try {
    stored = resourceLoadDocument.parse(row.resourceLoad).value;
  } catch {
    throw new AppError("validation_failed", "How this table was loaded cannot be read", {
      details: { reason: "unreadable_resource_load" },
    });
  }
  const connector = deps.registry.get(source.connectorId);
  if (!connector) throw new AppError("internal", "The connector of this connection is missing");
  // Las opciones se convierten a la versión de hoy del conector, o fallan sin tocar nada.
  const options = readStoredResourceOptions(connector, {
    settingsVersion: stored.settingsVersion,
    values: stored.options,
  });
  return await copyResource(deps, current, {
    target: input,
    table: row.tableName,
    options,
    typeOverrides: stored.typeOverrides,
    settingsVersion: source.manifest.settingsVersion,
    // Las opciones salieron de esta fila: la carga solo sigue si, al tomar el nombre, la fila es
    // la misma y ninguna otra carga la tomó desde que se leyó. Si no, un refresco que tardó en
    // abrir la fuente pisaría un "Cambiar y cargar de nuevo" que terminó entre medio, o volvería a
    // crear una tabla recién quitada (revisión).
    claim: { replaces: { id: row.id, loadId: row.loadId } },
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
  });
}

function fail(): never {
  throw new AppError("internal", "The materialization row is missing");
}

/**
 * Lo que `loadResource` y `refreshResource` comparten, una vez que cada una decidió que se puede:
 * abrir la fuente, leer con los topes de la instalación y pasar las filas al almacén, que cambia
 * la tabla de una vez y anota cómo se leyó junto con las columnas.
 *
 * Nada de aquí se llama sin haber pasado por `assertFullConnectionAccess`.
 */
async function copyResource(
  deps: ResourceDeps,
  current: Actor,
  input: {
    target: Target;
    table: string;
    options: FieldValues;
    typeOverrides: Readonly<Record<string, CommonType>>;
    settingsVersion: number;
    /**
     * Qué se espera de la fila de ese nombre al tomarlo (`MaterializeRequest`): una tabla nueva, o
     * la que se reemplaza. Un refresco da además la carga que leyó, porque sus opciones salieron
     * de la fila.
     */
    claim: { onlyNew: true } | { replaces: { id: string; loadId?: string | null } };
    signal?: AbortSignal;
    onProgress?: (progress: LoadProgress) => void;
  },
): Promise<LoadedTable> {
  const { target, table } = input;
  const resourceLoad: ResourceLoad = {
    settingsVersion: input.settingsVersion,
    options: { ...input.options },
    typeOverrides: { ...input.typeOverrides },
  };
  // Lo que se va a anotar tiene que poder guardarse: se sabe antes de pedirle nada a la fuente
  // (`materialize` lo vuelve a revisar antes de tomar el nombre).
  resourceLoadDocument.serialize(resourceLoad);
  // El plazo de la carga entera corre desde aquí: abrir la fuente y pedir la primera página pasan
  // antes de que `materialize` ponga el suyo, y una fuente que no termina de responder los dejaría
  // esperando sin fin.
  const timeoutMs = Math.min(
    MATERIALIZATION_MAX_LOAD_MS,
    deps.timeouts?.loadMs ?? MATERIALIZATION_MAX_LOAD_MS,
  );
  const { signal, stop } = deadlineOf(input.signal, timeoutMs, deps.timeouts?.after);
  let session: ConnectorSession | undefined;
  let cursor: ResultCursor | undefined;
  try {
    let rows = 0;
    let bytes = 0;
    const report = () => input.onProgress?.({ phase: "loading", bytes, total: 0, rows });
    ({ session } = await openSource(deps, target, signal));
    report();
    cursor = await readOf(session, {
      options: input.options,
      typeOverrides: input.typeOverrides,
      // Una fila más que el tope: así el almacén sabe que se pasó, no que justo llegó.
      maxRows: deps.limits.maxRows + 1,
      maxBatchRows: LOAD_BATCH_ROWS,
      maxBytesRead: deps.limits.maxBytesRead,
      timeoutMs,
      signal,
    });
    const reading = cursor;
    async function* batches() {
      for (let batch = await reading.next(); batch !== null; batch = await reading.next()) {
        rows += batch.length;
        bytes = reading.stats().bytesRead ?? bytes;
        report();
        yield batch;
      }
    }
    const record = await materialize(deps.db, deps.store, {
      workspaceId: target.workspaceId,
      connectionId: target.connectionId,
      table,
      columns: cursor.columns.map((column) => ({ name: column.name, type: column.type })),
      rows: batches(),
      resourceLoad,
      ...input.claim,
      maxRows: deps.limits.maxRows,
      signal,
      actorId: current.userId,
      ...(deps.now ? { now: deps.now } : {}),
    });
    return (await tablesOf(deps, target, { id: record.id }))[0] ?? fail();
  } catch (error) {
    await dropEmptyFailure(deps, target, table);
    // Empezaron a quitar la conexión mientras se leía el recurso (ADR 0056): ya no existe.
    if (isConnectionDeleting(error)) throw new AppError("not_found", "Connection not found");
    throw error;
  } finally {
    stop();
    if (cursor) await closeWithin(cursor, CLOSE_GRACE_MS);
    if (session) await closeWithin(session, CLOSE_GRACE_MS);
  }
}

// ── Lo que hay cargado ─────────────────────────────────────────────────────────────────

/** Las tablas cargadas desde la conexión, con cómo se leyó cada una, y los topes de la carga. */
export async function listResourceTables(
  deps: ResourceDeps,
  actor: Actor,
  target: Target,
): Promise<ResourceOverview> {
  await assertManager(deps.db, actor, target);
  await resourceSourceOf(deps, target);
  return {
    tables: await tablesOf(deps, target),
    limits: { maxRows: deps.limits.maxRows, maxBytesRead: deps.limits.maxBytesRead },
  };
}
