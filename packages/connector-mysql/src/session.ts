/**
 * La sesión de MySQL y MariaDB: una conexión, un llamado a la vez.
 *
 * Solo lectura (ADR 0233), en tres capas que no dependen de la credencial:
 * 1. Solo se ejecuta lo que empieza como una lectura y que el servidor, al prepararlo, dice que
 *    entrega columnas (`guard.ts`). Lo demás se rechaza sin correr.
 * 2. Cada consulta corre en una transacción de solo lectura, que se deshace al terminar.
 * 3. El texto viaja siempre como sentencia preparada: el servidor no acepta más de una.
 *
 * Además:
 * - Antes de cada consulta se fijan la zona horaria (UTC), los textos (utf8mb4), el modo y los
 *   plazos, y al terminar se comprueba que la consulta no cambió los ajustes con que se escriben
 *   los valores.
 * - El plazo se cuenta aquí, con un reloj propio; el del servidor es el respaldo si este proceso
 *   muere. Una consulta puede alargar el del servidor con una indicación, no el de aquí.
 * - Cancelar, pasarse del plazo o cerrar la sesión cierra la conexión desde otra
 *   (`KILL CONNECTION`), y el llamado siguiente abre una nueva. Quien canceló no espera a que el
 *   servidor conteste (puede tardar segundos); el llamado siguiente y el cierre sí lo esperan. El
 *   corte nombra la conexión abandonada: no puede caerle a lo que viene.
 */
import {
  type CallOptions,
  type Catalog,
  type ConnectorContext,
  cursorFromBatches,
  type ExecuteRequest,
  type IntrospectRequest,
  type NetworkEndpoint,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import type { Connection } from "mysql2";
import { readCatalog } from "./catalog";
import {
  CONNECT_TIMEOUT_MS,
  connectDriver,
  dispose,
  killRemote,
  type MysqlSettings,
  NO_ROW_LIMIT,
  ownQuery,
  resolveEndpoint,
  type ServerInfo,
  type ServerKind,
  serverInfo,
  untilAborted,
  wrongServer,
} from "./connection";
import { lostConnection, notARead, serverErrorOf, timedOut, toSourceError } from "./errors";
import { calculatesFormulas, cannotCalculate, namesValues } from "./formula-check";
import { changesSettingsByHint, readsServerFiles, startsAsRead } from "./guard";
import { RowFeed, type RunningStatement } from "./rows";
import { columnsOf, createRowConverter, paramText, type ResultField } from "./values";

export interface MysqlSession {
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  close(): Promise<void>;
}

/** Cuánto se espera a que el servidor suelte lo que tenía antes de dar la conexión por perdida. */
const RELEASE_TIMEOUT_MS = 5000;

/** El plazo más largo que se le pide al servidor, en milisegundos (casi 25 días). */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** Cuánto más que el reloj propio se le da al del servidor, que es solo el respaldo. */
const SERVER_MARGIN_MS = 1000;

/** El error de preparar algo que no se puede preparar (`load data`, `start transaction`…). */
const NOT_PREPARABLE = 1295;

/** Los ajustes con que el servidor escribe los valores, como los fija la sesión. */
const PINNED = [
  { name: "time_zone", value: "+00:00", harm: "its instants would be shifted" },
  { name: "character_set_results", value: "utf8mb4", harm: "its text would be read wrongly" },
] as const;

/** El plazo como número de milisegundos válido. Sin un número, el mínimo: nunca sin plazo. */
function timeoutOf(timeoutMs: number): number {
  if (Number.isNaN(timeoutMs)) return 1;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)));
}

/** El pedido que fija los ajustes de la sesión antes de una consulta. */
export function pinStatement(info: ServerInfo, timeoutMs: number): string {
  const server = Math.min(MAX_TIMEOUT_MS, timeoutOf(timeoutMs) + SERVER_MARGIN_MS);
  const seconds = Math.ceil(server / 1000);
  return [
    "SET NAMES utf8mb4",
    "@@SESSION.time_zone = '+00:00'",
    `@@SESSION.sql_mode = '${info.sqlMode}'`,
    `@@SESSION.sql_select_limit = ${NO_ROW_LIMIT}`,
    // Con el freno puesto, el servidor espera a que se lea: que aguante lo que dura el plazo.
    `@@SESSION.net_write_timeout = ${Math.min(31_536_000, seconds + 10)}`,
    info.mariadb
      ? `@@SESSION.max_statement_time = ${Math.min(31_536_000, server / 1000)}`
      : `@@SESSION.max_execution_time = ${server}`,
  ].join(", ");
}

/** Una sentencia preparada, con lo que la librería sabe de ella. */
interface Statement {
  readonly columns: readonly unknown[];
  readonly parameterCount: number;
  execute(values: readonly (string | null)[]): RunningStatement;
  close(): void;
}

function prepare(connection: Connection, sql: string): Promise<Statement> {
  return new Promise((resolve, reject) => {
    connection.prepare(sql, (error, statement) => {
      // Los tipos de la librería no dicen las columnas ni los parámetros, que sí trae.
      if (error) reject(error);
      else resolve(statement as unknown as Statement);
    });
  });
}

/** Una conexión abierta y lo que se sabe de ella. */
interface Link {
  readonly connection: Connection;
  readonly endpoint: NetworkEndpoint;
  readonly info: ServerInfo;
  dead: boolean;
  /** Si el servidor calcula bien las fórmulas. Se le pregunta antes de la primera. */
  formulas: boolean | undefined;
  /** Lo que está leyendo, para avisarle si la conexión se cae. */
  feed: RowFeed | undefined;
}

async function openLink(
  kind: ServerKind,
  settings: MysqlSettings,
  context: ConnectorContext,
  signal: AbortSignal,
): Promise<Link> {
  const endpoint = await resolveEndpoint(settings, context);
  const connection = await connectDriver(settings, endpoint, signal);
  const limit = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]);
  let info: ServerInfo;
  try {
    info = await untilAborted(serverInfo(connection), limit);
  } catch (error) {
    dispose(connection);
    throw signal.aborted ? error : toSourceError(error);
  }
  // Aquí y no solo en la prueba: una conexión se puede guardar sin probarla, y el servidor puede
  // cambiar detrás de la misma dirección. Vale también al reabrir.
  const mismatch = wrongServer(kind, info);
  if (mismatch !== undefined) {
    dispose(connection);
    throw mismatch;
  }
  const link: Link = {
    connection,
    endpoint,
    info,
    dead: false,
    formulas: undefined,
    feed: undefined,
  };
  connection.on("error", (error) => {
    link.dead = true;
    link.feed?.fail(error);
  });
  return link;
}

/** La consulta dejó cambiado un ajuste con el que el servidor escribe los valores. */
function settingChanged(setting: (typeof PINNED)[number]): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage: `The query changed ${setting.name}, so ${setting.harm}: it has to stay in ${setting.value}`,
  });
}

function refused(sourceMessage: string): SourceError {
  return new SourceError("syntax", "The source could not run the query", { sourceMessage });
}

export async function openMysqlSession(
  kind: ServerKind,
  settings: MysqlSettings,
  context: ConnectorContext,
  /** Solo lo cambia una prueba, para hacerse pasar por un servidor que responde mal. */
  checkFormulas: typeof calculatesFormulas = calculatesFormulas,
): Promise<MysqlSession> {
  let link: Link | undefined = await openLink(kind, settings, context, context.signal);
  let closed = false;
  let busy = false;
  /** Lo que hay que soltar cuando se cierra la sesión con un resultado abierto. */
  let releaseOpenResult: (() => Promise<void>) | undefined;
  /** Se cumple cuando el servidor contestó (o se dejó de esperar) todos los cortes pedidos. */
  let cutting: Promise<void> = Promise.resolve();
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

  /** La conexión de la sesión; si se perdió o se cortó, una nueva. */
  const acquire = async (signal: AbortSignal): Promise<Link> => {
    if (link === undefined || link.dead) {
      // Lo abandonado se corta antes: la sesión no tiene dos consultas corriendo a la vez, ni
      // suma conexiones a una cuenta que las tiene contadas.
      await untilAborted(cutting, signal);
      link = await openLink(kind, settings, context, signal);
    }
    return link;
  };

  const lose = (lost: Link): void => {
    lost.dead = true;
    dispose(lost.connection);
  };

  /** Anota un corte pedido, para que lo esperen la conexión siguiente y el cierre. */
  const pending = <T>(kill: Promise<T>): Promise<T> => {
    cutting = Promise.all([cutting, kill]).then(() => {});
    return kill;
  };

  /**
   * Abandona la conexión y pide cortar lo que esté corriendo en ella. La promesa se cumple cuando
   * el servidor contestó o se dejó de esperar; no falla.
   */
  const cut = (current: Link): Promise<unknown> => {
    if (current.dead) return Promise.resolve();
    current.dead = true;
    const { endpoint, info, connection } = current;
    return pending(
      killRemote(settings, endpoint, info.connectionId, "connection").finally(() =>
        dispose(connection),
      ),
    );
  };

  /**
   * Corre algo contra el servidor. Si la señal se cumple (cancelado o fuera de plazo), pide cortar
   * lo que corre y devuelve el motivo sin esperar la respuesta.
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
        cut(current);
        throw signal.reason;
      }
      // Lo que no contestó el servidor deja la conexión sin saber en qué quedó.
      if (serverErrorOf(error) === undefined && !(error instanceof SourceError)) lose(current);
      throw toSourceError(error);
    }
  };

  /** Deshace la transacción y suelta los candados con nombre que la consulta haya tomado. */
  const rollback = async (current: Link): Promise<void> => {
    if (current.dead) return;
    const limit = AbortSignal.timeout(RELEASE_TIMEOUT_MS);
    try {
      await untilAborted(ownQuery(current.connection, "ROLLBACK"), limit);
      await untilAborted(ownQuery(current.connection, "DO RELEASE_ALL_LOCKS()"), limit);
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
          readCatalog(current.connection, request.maxResources, current.info.mariadb),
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
      let statement: Statement | undefined;
      let released = false;

      /** Suelta lo que el llamado tenga tomado. Sirve para terminar bien, fallar o abandonar. */
      const release = async (): Promise<void> => {
        if (released) return;
        released = true;
        releaseOpenResult = undefined;
        clearTimeout(timer);
        try {
          if (current === undefined) return;
          const { feed } = current;
          current.feed = undefined;
          // Con la sentencia todavía corriendo, cerrar la conexión es lo que la corta.
          feed?.resume();
          if (feed && !feed.done) {
            const stopped = cut(current);
            // Quien canceló o pasó su plazo no espera; quien soltó el resultado, sí.
            if (!signal.aborted) await stopped;
          }
          if (!current.dead) statement?.close();
          await rollback(current);
        } finally {
          leave();
        }
      };

      try {
        if (readsServerFiles(request.sql)) {
          throw refused("LOAD_FILE is not supported: it reads files of the server");
        }
        const values = request.params.map(paramText);
        current = await acquire(signal);
        const used: Link = current;
        const run = (sql: string) => guarded(used, signal, () => ownQuery(used.connection, sql));

        await run(pinStatement(used.info, limits.timeoutMs));
        await run("SET SESSION TRANSACTION READ ONLY");
        await run("START TRANSACTION READ ONLY");
        if (used.info.mariadb && namesValues(request.sql)) {
          used.formulas ??= await checkFormulas(run);
          if (!used.formulas) throw cannotCalculate(used.info.version);
        }

        const prepared = await guarded(used, signal, async () => {
          try {
            return await prepare(used.connection, request.sql);
          } catch (error) {
            if (serverErrorOf(error)?.errno === NOT_PREPARABLE) throw notARead();
            throw error;
          }
        });
        statement = prepared;
        if (!startsAsRead(request.sql) || prepared.columns.length === 0) throw notARead();
        if (changesSettingsByHint(request.sql)) {
          throw refused("The SET_VAR hint is not supported: it changes how values are written");
        }
        if (prepared.parameterCount !== values.length) {
          throw refused("The query does not have one mark for each parameter");
        }

        const feed = new RowFeed(prepared.execute(values), used.connection);
        used.feed = feed;
        const fields: readonly ResultField[] | undefined = await guarded(used, signal, () =>
          feed.fields(),
        );
        if (fields === undefined) throw notARead();
        const columns = columnsOf(fields);
        const convert = createRowConverter(fields);
        const next = () => guarded(used, signal, () => feed.next());

        /**
         * Deja la conexión como estaba después de la última fila que se entrega, y comprueba
         * que las filas salieron con los ajustes de la sesión. Corre antes de entregar el último
         * lote: un resultado que salió mal no termina bien.
         */
        const finish = async (): Promise<void> => {
          feed.resume();
          if (!feed.done) {
            // Se llegó al tope de filas y la fuente sigue mandando: se corta la consulta, no la
            // conexión, para poder mirar después los ajustes.
            const kill = pending(
              killRemote(settings, used.endpoint, used.info.connectionId, "query"),
            );
            // Cancelar aquí tampoco espera la respuesta. La conexión se abandona aunque la
            // consulta termine sola: ese corte todavía puede caerle a lo que corra en ella.
            const outcome = await untilAborted(kill, signal).catch((reason) => {
              cut(used);
              throw reason;
            });
            // Un corte que no se sabe si llegó podría caerle a lo que venga: se abandona.
            if (outcome === "unknown") throw lostConnection();
            feed.discard();
            // Sin corte (no se pudo abrir la otra conexión), se lee lo que queda y se bota:
            // la conexión sigue sirviendo y el plazo del llamado sigue mandando.
            const limit =
              outcome === "killed"
                ? AbortSignal.any([signal, AbortSignal.timeout(RELEASE_TIMEOUT_MS)])
                : signal;
            await guarded(used, limit, () => feed.settled());
            // El pedido de corte pudo llegar con la consulta ya terminada: lo gasta este.
            if (outcome === "killed") await run("DO 0").catch(() => {});
          }
          const read = PINNED.map((setting) => `@@SESSION.${setting.name}`).join(", ");
          const [now] = await run(`SELECT ${read}`);
          PINNED.forEach((setting, index) => {
            if (now?.[index] !== setting.value) throw settingChanged(setting);
          });
          await release();
        };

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
              if (last) await finish();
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
        throw error;
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      // El llamado en curso corta su sentencia en la fuente, y se espera a que termine: también
      // si estaba abriendo una conexión nueva, que así no queda suelta.
      closing.abort(new AppError("internal", "The session is closed"));
      if (releaseOpenResult) await releaseOpenResult();
      await idle;
      await cutting;
      if (link && !link.dead) link.connection.end(() => {});
    },
  };
}
