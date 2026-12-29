/**
 * La sesión de lectura del almacén en Postgres: una conexión del rol aislado de una conexión de
 * archivos (ADR 0064), un
 * llamado a la vez. Tiene la forma de la sesión de un conector de la familia SQL, así el motor de
 * consultas la usa como a cualquier otra (ADR 0033).
 *
 * - Cada consulta corre en una transacción de solo lectura que fija todo lo que la sesión
 *   necesita (`set local`): el plazo, el esquema de la conexión como único lugar donde buscar las
 *   tablas, la zona UTC y las formas de salida que la conversión espera. Nada se fija al conectar:
 *   así la sesión funciona igual a través de un intermediario de conexiones que reparte una
 *   conexión distinta por transacción.
 * - La consulta va dentro de un cursor de la base (`declare … cursor for`), así que solo puede ser
 *   una lectura: lo demás (`set`, `do`, `commit`, `prepare`, `listen`, `copy`) ni siquiera corre.
 *   El resultado se pide por tandas (`fetch`): no se carga entero en memoria.
 * - Los dos plazos los puede cambiar la propia consulta (`set_config`) mientras entrega filas.
 *   La base cuenta el de cada sentencia de nuevo en cada tanda: la sesión lo fija antes de cada
 *   una, con el tiempo que queda, y ninguna tanda corre sin plazo. El de la transacción ociosa
 *   se cuenta cuando la tanda termina: la sesión lo fija de nuevo justo después de cada una, en el
 *   mismo pedido, así lo que la consulta haya hecho con él no llega a la espera.
 * - Cancelar suelta la conexión, y el pool le pide al servidor que corte lo que corría (ADR
 *   0069). Si ese pedido no llega, lo que corría termina, a más tardar, con su plazo.
 * - Los textos llegan siempre en UTF-8, que es como los lee la librería, y los decimales de punto
 *   flotante llegan completos. La consulta puede cambiar los dos ajustes de los que eso depende
 *   (`client_encoding` y `extra_float_digits`, con `set_config` o con una función que lo haga), y
 *   el servidor escribe las filas de un `fetch` recién cuando lo terminó, con los valores que haya
 *   entonces. Por eso cada tanda los fija antes del `fetch` y los lee después, en el mismo pedido:
 *   si alguno quedó cambiado, la tanda no se entrega y el llamado falla (ADR 0080).
 *
 * El aislamiento no depende de esta sesión: lo da el rol con que se conecta. La transacción de
 * solo lectura y el esquema fijo hacen que una consulta correcta funcione; ninguna consulta, por
 * armada que venga, llega más allá de lo que el rol puede leer.
 */
import {
  assertExecutionLimits,
  assertMaxResources,
  type CallOptions,
  type Catalog,
  type CatalogResource,
  type ColumnInfo,
  cursorFromBatches,
  type Row,
  SourceError,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import type { ClientBase, QueryArrayResult, QueryConfig } from "pg";
import { lostConnection, toStoreError } from "./postgres-errors";
import {
  columnsOf,
  commonTypeOfOid,
  createRowConverter,
  paramText,
  RAW_TEXT_TYPES,
} from "./postgres-values";
import type { StoreSession } from "./types";

/** Cuánto se espera a que el servidor suelte lo que tenía antes de dar la conexión por perdida. */
const RELEASE_TIMEOUT_MS = 5000;
/** El plazo de una lectura del catálogo. */
const INTROSPECT_TIMEOUT_MS = 30_000;
/** El plazo más largo que el servidor acepta, en milisegundos (casi 25 días). */
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;
/** La codificación con que se piden y se leen todos los textos: la que la librería decodifica. */
const READ_ENCODING = "UTF8";
/**
 * Con cuántos dígitos de más escribe el servidor un decimal de punto flotante
 * (`extra_float_digits`). Con este valor lo escribe completo: leído de vuelta es el mismo número.
 * De 0 para abajo lo redondea.
 */
const FLOAT_DIGITS = 3;

type Text = string | null;

/** Un nombre citado: dentro de las comillas dobles solo se repite la comilla. */
export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** El plazo como lo acepta el servidor: un entero de milisegundos, de 1 al tope. */
function serverTimeout(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs)) return 1;
  return Math.min(MAX_STATEMENT_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)));
}

/**
 * Cuánto puede quedar la transacción abierta sin hacer nada: si quien lee desaparece sin cerrar,
 * la base la cierra sola y suelta sus tablas.
 */
function setIdleTimeout(timeoutMs: number): string {
  return `set local idle_in_transaction_session_timeout = ${serverTimeout(timeoutMs)}`;
}

/** Cuánto puede correr una sentencia de la transacción. */
function setStatementTimeout(timeoutMs: number): string {
  return `set local statement_timeout = ${serverTimeout(timeoutMs)}`;
}

/**
 * Fija lo que le queda a la transacción: cuánto puede correr una sentencia y cuánto puede
 * quedar la transacción abierta sin hacer nada.
 */
function setTimeouts(timeoutMs: number): string {
  return `${setStatementTimeout(timeoutMs)}; ${setIdleTimeout(timeoutMs)}`;
}

/**
 * Un ajuste de la sesión del que depende cómo escribe el servidor los valores de una fila, y que
 * la consulta puede cambiar mientras corre.
 */
interface PinnedSetting {
  readonly name: string;
  /** El valor que fija la sesión, escrito como lo dice el servidor en un `show`. */
  readonly value: string;
  /** Qué le pasaría al resultado con otro valor. Va en el mensaje de la fuente. */
  readonly harm: string;
}

/**
 * Los ajustes que cada tanda fija antes del `fetch` y lee después. Son los que, cambiados,
 * entregan un valor distinto del que hay en la base sin dar error:
 *
 * - `client_encoding`: la librería lee siempre UTF-8, y con otra codificación el texto llega mal
 *   decodificado (como otro cambio en el conector de Postgres).
 * - `extra_float_digits`: de 0 para abajo el servidor redondea los decimales de punto flotante al
 *   escribirlos (`123456.789` sale como `100000`).
 *
 * Lo demás que `beginRead` fija (`DateStyle`, `IntervalStyle`, `bytea_output`) o falla en el
 * conversor si la consulta lo cambia, o no cambia el valor que llega: ver el ADR 0080.
 *
 * El orden importa solo para leer lo que contesta el pedido (`FetchPlan.reads`).
 */
const PINNED_SETTINGS: readonly PinnedSetting[] = [
  { name: "client_encoding", value: READ_ENCODING, harm: "its text would be read wrongly" },
  {
    name: "extra_float_digits",
    value: String(FLOAT_DIGITS),
    harm: "its floating point numbers would lose digits",
  },
];

const pinSetting = (setting: PinnedSetting): string =>
  `set local ${setting.name} = '${setting.value}'`;

/**
 * Es `show` y no `current_setting(…)`: un `show` no resuelve ningún nombre, y la consulta puede
 * cambiar el `search_path` de la transacción y poner primera una función suya con ese nombre.
 */
const showSetting = (setting: PinnedSetting): string => `show ${setting.name}`;

/**
 * Abre la transacción de solo lectura de una consulta. El `select 1` del final fija la
 * transacción en solo lectura: antes de la primera consulta, el servidor deja pasar un
 * `set transaction read write`, y la consulta de una persona no debe poder hacerlo.
 *
 * Siempre lleva plazo. Uno más largo que el que el servidor acepta se recorta a ese tope.
 */
export function beginRead(schema: string, timeoutMs: number): string {
  return [
    "begin read only",
    // Los dos ajustes de `PINNED_SETTINGS` van ya aquí: el texto de la consulta se lee, al
    // declararla, con la codificación de la sesión, y no con la que haya dejado quien la usó antes.
    ...PINNED_SETTINGS.map(pinSetting),
    setTimeouts(timeoutMs),
    `set local search_path = ${quoteIdent(schema)}`,
    "set local TimeZone = 'UTC'",
    "set local DateStyle = 'ISO, YMD'",
    "set local IntervalStyle = 'postgres'",
    "set local bytea_output = 'hex'",
    // En un texto entre comillas simples la barra invertida es un carácter más, como declara el
    // dialecto del almacén (`stringEscape: "doubled"`, ADR 0066). Una base puede traerlo al
    // revés: fijarlo aquí hace que el analizador y el filtro de solo lectura lean los textos
    // igual que el servidor, esté como esté configurado.
    "set local standard_conforming_strings = on",
    // Un cursor se planifica, por defecto, para entregar rápido las primeras filas. Aquí se
    // leen todas las que se piden: se planifica como una consulta cualquiera.
    "set local cursor_tuple_fraction = 1",
    "select 1",
  ].join("; ");
}

/** El cursor con que la sesión lee una consulta. Vive lo que su transacción. */
const READ_CURSOR = '"mixto_read"';

/** Una consulta que la librería manda siempre como sentencia preparada: una sola sentencia. */
interface PreparedStatement extends QueryConfig<Text[]> {
  readonly queryMode: "extended";
}

/**
 * Deja la consulta dentro de un cursor de la base, sin correrla todavía. Va como sentencia
 * preparada aunque no traiga valores: así el servidor rechaza un texto con más de una sentencia,
 * y lo que sigue a `for` solo puede ser una lectura.
 */
export function declareRead(sql: string, values: Text[]): PreparedStatement {
  return {
    text: `declare ${READ_CURSOR} no scroll cursor for ${sql}`,
    values,
    queryMode: "extended",
  };
}

type Fetched = QueryArrayResult<Text[]>;

/**
 * El pedido de una tanda: sus sentencias en orden y cuáles son las que importan. El resto fija
 * plazos y ajustes y no entrega nada.
 */
export interface FetchPlan {
  readonly text: string;
  readonly statements: number;
  /** La posición del `fetch`, la única sentencia que entrega filas. */
  readonly fetch: number;
  /** La posición de la sentencia que lee cada ajuste, en el orden de `PINNED_SETTINGS`. */
  readonly reads: readonly number[];
}

/**
 * Pide la tanda siguiente. Todo va en un solo pedido, en este orden:
 *
 * 1. Los plazos (`setTimeouts`), con el tiempo que queda: el servidor arma el de la sentencia al
 *    empezar a leer cada una, así que va antes.
 * 2. Los ajustes de `PINNED_SETTINGS`, fijados otra vez: lo que la consulta haya dejado en la
 *    tanda anterior, o al planificarse, no llega a esta.
 * 3. El `fetch`. La consulta corre solo aquí dentro.
 * 4. Cada ajuste, leído con `show`. El servidor corre el `fetch` entero y recién entonces escribe
 *    sus filas (pasa cada valor a texto y lo convierte a la codificación del cliente), así que
 *    todas las filas de la tanda salen con los valores que estas lecturas dicen. Nada de la
 *    consulta corre entre el `fetch` y ellas, y no dependen del aviso que manda el servidor
 *    (`ParameterStatus`), que no dice un cambio y su vuelta dentro de un mismo pedido.
 * 5. El plazo de la transacción ociosa, de nuevo: el servidor lo cuenta cuando la tanda termina,
 *    y la consulta lo pudo cambiar. Va último, así entre la tanda y este plazo no hay un momento
 *    en que la transacción espere sin él.
 *
 * El pedido es de la sesión: no lleva texto de quien escribe la consulta (esa va en el `declare`,
 * como sentencia preparada), así que corre por el protocolo simple y todo su texto es ASCII.
 *
 * Si la tanda falla, lo que viene después no corre: la transacción queda abortada, sin el cursor
 * ni sus tablas (la base las suelta al abortar), y la sesión la deshace en seguida.
 */
export function fetchPlan(count: number, timeoutMs: number): FetchPlan {
  const rows = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
  const statements = [
    // Las dos sentencias de `setTimeouts`, una por una: el pedido cuenta sus sentencias.
    setStatementTimeout(timeoutMs),
    setIdleTimeout(timeoutMs),
    ...PINNED_SETTINGS.map(pinSetting),
    `fetch forward ${rows} from ${READ_CURSOR}`,
    ...PINNED_SETTINGS.map(showSetting),
    setIdleTimeout(timeoutMs),
  ];
  const fetch = 2 + PINNED_SETTINGS.length;
  return {
    text: statements.join("; "),
    statements: statements.length,
    fetch,
    reads: PINNED_SETTINGS.map((_, index) => fetch + 1 + index),
  };
}

/** Lo que entrega una tanda: sus filas, y lo que dijo el servidor de cada ajuste. */
interface Batch {
  readonly result: Fetched;
  /** En el orden de `PINNED_SETTINGS`: los valores con que el servidor escribió las filas. */
  readonly settings: readonly string[];
}

/**
 * Lo que contestó el servidor al pedido de una tanda. La librería entrega un resultado por
 * sentencia, en orden. Falla cerrado: solo cuenta como tanda si el pedido llegó hasta el final,
 * el `fetch` contestó un `FETCH` y cada lectura un `SHOW` con una sola fila de un solo texto.
 * Cualquier otra cosa (`undefined`) es una conexión que no contestó lo que se pidió: tomarla por
 * una tanda vacía terminaría la lectura corta y sin error.
 */
export function batchOf(answer: Fetched | Fetched[], plan: FetchPlan): Batch | undefined {
  if (!Array.isArray(answer) || answer.length !== plan.statements) return undefined;
  const result = answer[plan.fetch];
  if (result?.command !== "FETCH") return undefined;
  const settings: string[] = [];
  for (const position of plan.reads) {
    const read = answer[position];
    const [row] = read?.rows ?? [];
    const [value] = row ?? [];
    if (read?.command !== "SHOW" || read.rows.length !== 1 || row?.length !== 1) return undefined;
    if (typeof value !== "string") return undefined;
    settings.push(value);
  }
  return { result, settings };
}

/**
 * La consulta dejó cambiado un ajuste con el que el servidor escribe las filas: lo que llegó no es
 * lo que hay en la base. El mensaje nombra el ajuste y su valor, que son de la sesión: nada de la
 * consulta ni de sus filas.
 */
function settingChanged(setting: PinnedSetting): SourceError {
  return new SourceError("syntax", "The store could not run the query", {
    sourceMessage: `The query changed ${setting.name}, so ${setting.harm}: it has to stay in ${setting.value}`,
  });
}

function timedOut(): SourceError {
  return new SourceError("timeout", "The query took too long");
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("The server did not answer in time")), ms).unref();
    }),
  ]);
}

/** Las tablas del esquema de la conexión que el rol puede leer. */
const TABLES_SQL = `
select c.relname, c.reltuples::float8::text, c.oid::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = $1 and c.relkind in ('r', 'p') and has_table_privilege(c.oid, 'SELECT')
order by c.relname
limit $2`;

const COLUMNS_SQL = `
select a.attrelid::text, a.attname, a.atttypid::int4::text,
       format_type(a.atttypid, a.atttypmod), (not a.attnotnull)::text
from pg_attribute a
where a.attrelid = any($1::text[]::oid[]) and a.attnum > 0 and not a.attisdropped
  and has_column_privilege(a.attrelid, a.attnum, 'SELECT')
order by a.attrelid, a.attnum`;

/** Una sesión sobre una conexión de la base ya abierta con el rol de lectura de la conexión. */
export function createStoreSession(
  client: ClientBase,
  schema: string,
  releaseClient: (error?: Error) => void,
): StoreSession {
  let closed = false;
  let busy = false;
  let broken = false;
  /** La conexión ya volvió al pool (o se descartó). */
  let returned = false;
  /** Lo que hay que soltar cuando se cierra la sesión con un resultado abierto. */
  let releaseOpenResult: (() => Promise<void>) | undefined;

  const onError = () => {
    broken = true;
  };
  client.on("error", onError);

  /** Devuelve la conexión al pool, una sola vez. Con un error, el pool la cierra y la descarta. */
  const giveBack = (error?: Error): void => {
    if (returned) return;
    returned = true;
    client.off("error", onError);
    releaseClient(error);
  };

  const enter = (call: CallOptions): void => {
    if (closed) throw new AppError("internal", "The session is closed");
    if (busy) throw new AppError("internal", "The session is busy with another call");
    if (broken) throw lostConnection();
    call.signal.throwIfAborted();
    busy = true;
  };

  /**
   * Da la conexión por perdida: el pool la cierra en vez de guardarla, y lo que esperaba
   * respuesta se rechaza.
   */
  const lose = (): void => {
    broken = true;
    giveBack(new Error("The connection to the store was dropped"));
  };

  /**
   * Corre algo contra el servidor. Si se cancela mientras corre, suelta la conexión y deja de
   * esperar: el pool le pide al servidor que corte lo que corría (ADR 0069).
   */
  const guarded = async <T>(call: CallOptions, work: () => Promise<T>): Promise<T> => {
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => {
        lose();
        reject(call.signal.reason);
      };
      call.signal.addEventListener("abort", onAbort, { once: true });
    });
    aborted.catch(() => {});
    try {
      return await Promise.race([work(), aborted]);
    } catch (error) {
      if (call.signal.aborted) throw call.signal.reason;
      throw toStoreError(error);
    } finally {
      if (onAbort) call.signal.removeEventListener("abort", onAbort);
    }
  };

  const rollback = async (): Promise<void> => {
    if (broken) return;
    await withTimeout(client.query("rollback"), RELEASE_TIMEOUT_MS).catch(lose);
  };

  const textQuery = (text: string, values: unknown[]) =>
    client.query<Text[]>({ text, values, rowMode: "array", types: RAW_TEXT_TYPES });

  return {
    async introspect(request, call): Promise<Catalog> {
      // The store does not go through the connector contract, so its limits are checked here. With a
      // `NaN`, "am I over?" is false and everything is returned.
      const maxResources = assertMaxResources(request, {
        connector: "materialization",
        method: "introspect",
      });
      enter(call);
      try {
        await guarded(call, () => client.query(beginRead(schema, INTROSPECT_TIMEOUT_MS)));
        try {
          return await guarded(call, async () => {
            const found = await textQuery(TABLES_SQL, [schema, maxResources + 1]);
            const truncated = found.rows.length > maxResources;
            const rows = found.rows.slice(0, maxResources);
            const columns = new Map<string, ColumnInfo[]>();
            if (rows.length > 0) {
              const described = await textQuery(COLUMNS_SQL, [rows.map((row) => row[2] ?? "")]);
              for (const row of described.rows) {
                const [oid, name, typeOid, typeName, nullable] = row.map((cell) => cell ?? "");
                const key = oid ?? "";
                const list = columns.get(key) ?? [];
                list.push({
                  name: name ?? "",
                  type: commonTypeOfOid(Number(typeOid)),
                  sourceType: typeName ?? "",
                  nullable: nullable === "true",
                });
                columns.set(key, list);
              }
            }
            const resources: CatalogResource[] = rows.map((row) => {
              const [name, tuples, oid] = row;
              const estimated = tuples === null || tuples === undefined ? -1 : Number(tuples);
              return {
                path: [name ?? ""],
                kind: "table",
                columns: columns.get(oid ?? "") ?? [],
                ...(Number.isFinite(estimated) && estimated >= 0
                  ? { rowCount: Math.round(estimated) }
                  : {}),
              };
            });
            return { resources, truncated };
          });
        } finally {
          await rollback();
        }
      } finally {
        busy = false;
      }
    },

    async execute(request, call) {
      const limits = assertExecutionLimits(request.limits, {
        connector: "materialization",
        method: "execute",
      });
      enter(call);
      let released = false;
      const release = async (): Promise<void> => {
        if (released) return;
        released = true;
        releaseOpenResult = undefined;
        try {
          // Deshacer la transacción cierra su cursor y todo lo que la consulta fijó en ella.
          if (!broken) await withTimeout(client.query("rollback"), RELEASE_TIMEOUT_MS);
        } catch {
          lose();
        } finally {
          busy = false;
        }
      };
      try {
        const batchRows = Math.max(1, limits.maxBatchRows);
        const deadline = performance.now() + serverTimeout(limits.timeoutMs);
        let delivered = 0;
        const wanted = () => Math.max(1, Math.min(batchRows, limits.maxRows - delivered));
        const fetch = async (count: number): Promise<Fetched> => {
          try {
            return await guarded(call, async () => {
              const left = deadline - performance.now();
              if (left < 1) throw timedOut();
              const plan = fetchPlan(count, left);
              const answer: Fetched | Fetched[] = await client.query<Text[]>({
                text: plan.text,
                rowMode: "array",
                types: RAW_TEXT_TYPES,
              });
              const batch = batchOf(answer, plan);
              if (batch === undefined) throw lostConnection();
              // Las filas salieron con los ajustes que dice el servidor ahora: con otra
              // codificación vendrían mal decodificadas, y con menos dígitos, redondeadas. Las dos,
              // sin error.
              PINNED_SETTINGS.forEach((setting, index) => {
                if (batch.settings[index] !== setting.value) throw settingChanged(setting);
              });
              return batch.result;
            });
          } catch (error) {
            // Una tanda que falla deja la transacción abortada y sin el plazo ocioso de la sesión
            // (vuelve al de la base): se deshace ahora, sin esperar a que cierren el cursor.
            await release();
            throw error;
          }
        };

        await guarded(call, () => client.query(beginRead(schema, limits.timeoutMs)));
        await guarded(call, () =>
          client.query(declareRead(request.sql, request.params.map(paramText))),
        );
        const first = await fetch(wanted());
        const columns = columnsOf(first.fields);
        const convert = createRowConverter(columns);

        async function* batches(): AsyncGenerator<readonly Row[]> {
          let { rows } = first;
          let asked = wanted();
          for (;;) {
            if (rows.length === 0) return;
            delivered += rows.length;
            yield rows.map(convert);
            // Menos filas que las pedidas: no hay más.
            if (delivered >= limits.maxRows || rows.length < asked) return;
            call.signal.throwIfAborted();
            asked = wanted();
            rows = (await fetch(asked)).rows;
          }
        }

        releaseOpenResult = release;
        return cursorFromBatches(columns, batches(), { onClose: release });
      } catch (error) {
        await release();
        throw error;
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      if (releaseOpenResult) {
        await releaseOpenResult();
      } else if (busy) {
        // Un llamado sigue en curso: su conexión no vuelve al pool, donde otra sesión la
        // tomaría con esa transacción todavía abierta.
        lose();
      }
      // Una consulta puede tomar candados de la base que duran más que su transacción
      // (`pg_advisory_lock`). `discard all` los suelta, junto con cualquier otra cosa que la
      // sesión guarde, antes de devolver la conexión al pool. Dentro de una transacción falla:
      // si alguna quedó abierta, la conexión se descarta en vez de volver.
      if (!broken) {
        await withTimeout(client.query("discard all"), RELEASE_TIMEOUT_MS).catch(lose);
      }
      // Una conexión perdida no vuelve al pool: se descarta.
      giveBack(broken ? new Error("The connection to the store was lost") : undefined);
    },
  };
}
