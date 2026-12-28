/**
 * La sesión de SQL Server: una conexión, un llamado a la vez.
 *
 * Que no se escriba lo garantizan los permisos de la cuenta (`access.ts`): con una que pueda
 * escribir no se abre. Además, como redes que no dependen de eso:
 * - No se ejecuta lo que sale del servidor o lee sus archivos (`guard.ts`).
 * - Cada consulta corre dentro de una transacción que siempre se deshace.
 *
 * El plazo se cuenta aquí, con un reloj propio. Cancelar o pasarse del plazo manda al servidor el
 * aviso de corte; si no lo confirma, se cierra la conexión y el llamado siguiente abre otra.
 */
import {
  type CallOptions,
  type Catalog,
  type ConnectorContext,
  cursorFromBatches,
  type ExecuteRequest,
  type IntrospectRequest,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { type Connection, Request, TYPES } from "@mixto/source-kit/tds";
import { findWriting, linkedServersError, reachesOtherServers } from "./access";
import { readCatalog } from "./catalog";
import {
  CANCEL_TIMEOUT_MS,
  CONNECT_TIMEOUT_MS,
  connectDriver,
  dispose,
  ownQuery,
  retryPassing,
  type ServerInfo,
  type SqlServerSettings,
  serverInfo,
  untilAborted,
} from "./connection";
import { lostConnection, serverNumberOf, timedOut, toSourceError } from "./errors";
import { reachesOutside } from "./guard";
import { accountError } from "./refusal";
import { RowFeed } from "./rows";
import { columnsOf, convertValue, paramText } from "./values";

export interface SqlServerSession {
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  close(): Promise<void>;
}

/** El plazo más largo que entienden el reloj y el servidor, en milisegundos (casi 25 días). */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** El plazo como número de milisegundos válido. Sin un número, el mínimo: nunca sin plazo. */
function timeoutOf(timeoutMs: number): number {
  if (Number.isNaN(timeoutMs)) return 1;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)));
}

/**
 * Abre la transacción de una consulta. Con `XACT_ABORT`, un error o un corte la deshacen; con
 * `LOCK_TIMEOUT`, el servidor no espera un candado más que el plazo, aunque este proceso muera.
 */
export function beginStatement(timeoutMs: number): string {
  return `SET XACT_ABORT ON; SET LOCK_TIMEOUT ${timeoutOf(timeoutMs)}; BEGIN TRANSACTION`;
}

const ROLLBACK_SQL = "IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION";

/** Una conexión abierta y lo que se sabe de ella. */
interface Link {
  readonly connection: Connection;
  readonly info: ServerInfo;
  dead: boolean;
  /** Lo que está leyendo, para avisarle si la conexión se cae. */
  feed: RowFeed | undefined;
}

/**
 * Conecta y examina la cuenta. Se examina aquí y no solo en la prueba de la conexión: sus permisos
 * y los enlaces del servidor pueden cambiar después de guardarla.
 */
async function openChecked(
  settings: SqlServerSettings,
  context: ConnectorContext,
  limit: AbortSignal,
): Promise<{ connection: Connection; info: ServerInfo }> {
  const connection = await connectDriver(settings, context, limit);
  try {
    const info = await untilAborted(serverInfo(connection), limit);
    const ask = (sql: string) => untilAborted(ownQuery(connection, sql), limit);
    const found = await findWriting(ask, info.engineEdition, settings.database);
    if (found) throw accountError(settings.database, settings.user, found);
    if (!settings.allowLinkedServers && (await reachesOtherServers(ask, info.engineEdition))) {
      throw linkedServersError();
    }
    return { connection, info };
  } catch (error) {
    dispose(connection);
    throw error;
  }
}

async function openLink(
  settings: SqlServerSettings,
  context: ConnectorContext,
  signal: AbortSignal,
): Promise<Link> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]);
  let connection: Connection;
  let info: ServerInfo;
  try {
    ({ connection, info } = await retryPassing(limit, () => openChecked(settings, context, limit)));
  } catch (error) {
    throw signal.aborted ? signal.reason : toSourceError(error);
  }
  const link: Link = { connection, info, dead: false, feed: undefined };
  const drop = (error: unknown): void => {
    link.dead = true;
    link.feed?.fail(error);
    link.feed?.complete(undefined);
  };
  connection.on("error", drop);
  connection.on("end", () => drop(lostConnection()));
  return link;
}

function refused(sourceMessage: string): SourceError {
  return new SourceError("syntax", "The source could not run the query", { sourceMessage });
}

export async function openSqlServerSession(
  settings: SqlServerSettings,
  context: ConnectorContext,
): Promise<SqlServerSession> {
  let link: Link | undefined = await openLink(settings, context, context.signal);
  let closed = false;
  let busy = false;
  /** Lo que hay que soltar cuando se cierra la sesión con un resultado abierto. */
  let releaseOpenResult: (() => Promise<void>) | undefined;
  /** Corta el llamado en curso cuando se cierra la sesión. */
  const closing = new AbortController();
  /** Se cumple cuando el llamado en curso soltó todo. */
  let idle = Promise.resolve();
  let leave = (): void => {};

  const enter = (call: CallOptions): void => {
    if (closed) throw new AppError("internal", "The session is closed");
    if (busy) throw new AppError("internal", "The session is busy with another call");
    call.signal.throwIfAborted();
    busy = true;
    idle = new Promise((resolve) => {
      leave = () => {
        busy = false;
        resolve();
      };
    });
  };

  /** La conexión de la sesión; si se perdió o se cerró, una nueva. */
  const acquire = async (signal: AbortSignal): Promise<Link> => {
    if (link === undefined || link.dead) link = await openLink(settings, context, signal);
    return link;
  };

  const lose = (lost: Link): void => {
    lost.dead = true;
    dispose(lost.connection);
  };

  /** Corta la consulta en el servidor. Si no lo confirma a tiempo, cierra la conexión. */
  const cut = async (current: Link, feed: RowFeed): Promise<void> => {
    if (current.dead || feed.done) return;
    current.connection.cancel();
    feed.discard();
    try {
      await untilAborted(feed.settled(), AbortSignal.timeout(CANCEL_TIMEOUT_MS));
    } catch {
      lose(current);
    }
  };

  /**
   * Corre algo contra el servidor. Si la señal se cumple (cancelado o fuera de plazo), corta lo
   * que corre antes de devolver el motivo.
   */
  const guarded = async <T>(
    current: Link,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T> => {
    try {
      signal.throwIfAborted();
      return await untilAborted(work(), signal);
    } catch (error) {
      if (signal.aborted) {
        // Sin una consulta a la que avisarle el corte, cerrar la conexión es lo que la suelta.
        if (current.feed) await cut(current, current.feed);
        else lose(current);
        throw signal.reason;
      }
      // Lo que no contestó el servidor deja la conexión sin saber en qué quedó.
      if (serverNumberOf(error) === undefined && !(error instanceof SourceError)) lose(current);
      throw toSourceError(error);
    }
  };

  /** Deshace la transacción de la consulta. */
  const rollback = async (current: Link): Promise<void> => {
    if (current.dead) return;
    try {
      const limit = AbortSignal.timeout(CANCEL_TIMEOUT_MS);
      await untilAborted(ownQuery(current.connection, ROLLBACK_SQL), limit);
    } catch {
      lose(current);
    }
  };

  return {
    async introspect(request, call) {
      enter(call);
      const signal = AbortSignal.any([call.signal, closing.signal]);
      try {
        const current = await acquire(signal);
        return await guarded(current, signal, () =>
          retryPassing(signal, () => readCatalog(current.connection, request.maxResources)),
        );
      } finally {
        leave();
      }
    },

    async execute(request, call) {
      enter(call);
      const { limits } = request;
      // El plazo corre desde aquí y cubre hasta la última fila.
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(timedOut()), timeoutOf(limits.timeoutMs));
      const signal = AbortSignal.any([call.signal, deadline.signal, closing.signal]);
      let current: Link | undefined;
      let releasing: Promise<void> | undefined;
      /** Si hay algo esperando al servidor, que al cortarse suelta por su cuenta. */
      let waiting = false;

      const letGo = async (): Promise<void> => {
        releaseOpenResult = undefined;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        try {
          if (current === undefined) return;
          const { feed } = current;
          if (feed) await cut(current, feed);
          current.feed = undefined;
          await rollback(current);
        } finally {
          leave();
        }
      };
      /**
       * Suelta lo que el llamado tenga tomado. Sirve para terminar bien, fallar o abandonar, y
       * quien llama mientras ya se está soltando espera a que termine.
       */
      const release = (): Promise<void> => {
        releasing ??= letGo();
        return releasing;
      };
      // El plazo y el corte valen aunque quien lee no pida más filas.
      const onAbort = (): void => {
        if (!waiting) void release();
      };
      const fromServer = async <T>(used: Link, work: () => Promise<T>): Promise<T> => {
        waiting = true;
        try {
          return await guarded(used, signal, work);
        } finally {
          waiting = false;
        }
      };

      try {
        if (reachesOutside(request.sql)) {
          throw refused(
            "Functions that open another connection or read files of the server are not supported",
          );
        }
        // La marca del dialecto lleva el nombre del parámetro (`@p1`).
        const values = request.params.map((param) => [param.name, paramText(param)] as const);
        current = await acquire(signal);
        const used: Link = current;

        await fromServer(used, () => ownQuery(used.connection, beginStatement(limits.timeoutMs)));

        const feed = new RowFeed();
        const statement = new Request(request.sql, (error) => feed.complete(error));
        // Los valores viajan como texto; la marca del dialecto les da su tipo.
        for (const [name, value] of values) statement.addParameter(name, TYPES.NVarChar, value);
        feed.watch(statement);
        feed.onSecondResult = () => {
          feed.fail(refused("The query gives more than one result: only one can be read"));
        };
        used.feed = feed;
        used.connection.execSql(statement);
        signal.addEventListener("abort", onAbort);

        const fields = await fromServer(used, () => feed.fields());
        if (fields === undefined) throw refused("The query does not give a result");
        const columns = columnsOf(fields);
        const next = () => fromServer(used, () => feed.next());
        const convert = (raw: readonly unknown[]) =>
          fields.map((field, index) => convertValue(field, raw[index]));

        const batchRows = Math.max(1, Math.floor(limits.maxBatchRows));
        async function* batches(): AsyncGenerator<readonly Row[]> {
          let delivered = 0;
          let ahead: unknown[] | undefined;
          try {
            for (;;) {
              signal.throwIfAborted();
              const wanted = Math.max(1, Math.min(batchRows, limits.maxRows - delivered));
              const rows: unknown[][] = ahead ? [ahead] : [];
              ahead = undefined;
              while (rows.length < wanted) {
                const row = await next();
                if (row === undefined) break;
                rows.push(row);
              }
              delivered += rows.length;
              let last = rows.length < wanted || delivered >= limits.maxRows;
              if (!last) {
                ahead = await next();
                last = ahead === undefined;
              }
              const converted = rows.map(convert);
              // Antes de entregar el último lote se suelta todo: se corta lo que la fuente siga
              // mandando y se deshace la transacción.
              if (last) await release();
              if (converted.length > 0) yield converted;
              if (last) return;
            }
          } catch (error) {
            await release();
            if (signal.aborted) throw signal.reason;
            throw error;
          }
        }

        // Un cierre o un corte que llegó mientras llegaban las columnas: hasta aquí nadie más
        // puede soltar el llamado, y `close` lo está esperando.
        signal.throwIfAborted();
        releaseOpenResult = release;
        return cursorFromBatches(columns, batches(), { onClose: release });
      } catch (error) {
        await release();
        if (signal.aborted) throw signal.reason;
        // Un error de la consulta llega por la fila o las columnas, ya convertido.
        throw error;
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      // El llamado en curso corta su consulta en la fuente, y se espera a que termine: también
      // si estaba abriendo una conexión nueva, que así no queda suelta.
      closing.abort(new AppError("internal", "The session is closed"));
      if (releaseOpenResult) await releaseOpenResult();
      await idle;
      if (link && !link.dead) dispose(link.connection);
    },
  };
}
