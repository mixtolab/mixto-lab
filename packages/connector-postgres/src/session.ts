/**
 * La sesión de Postgres: una conexión, un llamado a la vez.
 *
 * - Cada consulta corre en una transacción de solo lectura, con el plazo que le queda. La
 *   transacción es el candado: aunque la credencial pueda escribir, la sesión no escribe.
 * - Con una cuenta que llega a los archivos o a los programas del servidor no corre nada: la
 *   transacción no impide eso. Se mira en cada transacción, antes de la consulta (ADR 0234,
 *   `server-access.ts`).
 * - Un resultado se lee por lotes con un cursor de la base (`declare … cursor for`, `fetch`):
 *   no se carga entero en memoria.
 * - La consulta puede cambiar sus propios plazos (`set_config(…, true)`), y el servidor vuelve a
 *   mirar el plazo en cada lote. Por eso la sesión los fija de nuevo antes de cada lote, con el
 *   tiempo que queda, y otra vez al terminar el lote: ningún lote corre sin plazo y ninguna
 *   espera entre lotes queda con lo que puso la consulta (ADR 0059).
 * - Los textos llegan siempre en UTF-8, que es como los lee la librería, y los decimales de punto
 *   flotante llegan completos. La consulta puede cambiar los dos ajustes de los que eso depende
 *   (`client_encoding` y `extra_float_digits`, con `set_config` o con una función que lo haga), y
 *   el servidor escribe las filas de un `fetch` recién cuando lo terminó, con los valores que haya
 *   entonces. Por eso cada pedido de lote los fija antes del `fetch` y los lee después, en el
 *   mismo pedido: si alguno quedó cambiado, el lote no se entrega y el llamado falla (ADR 0059,
 *   "Cambios del arreglo" y "Cambios de la revisión del arreglo").
 * - El texto de quien escribe la consulta viaja siempre dentro de una sentencia preparada, donde
 *   el servidor no acepta más de una sentencia: nunca en un pedido simple.
 * - Lo que no cabe en un cursor (lo que no es una lectura) corre una sola vez, para que el
 *   servidor diga por qué no es una lectura, y nunca entrega filas.
 * - Cancelar corta lo que corre en el servidor (desde otra conexión) y deja la sesión usable.
 */
import {
  type CallOptions,
  type Catalog,
  type CatalogResource,
  type ColumnInfo,
  type ConnectorContext,
  cursorFromBatches,
  type Estimate,
  type EstimateRequest,
  type ExecuteRequest,
  type IntrospectRequest,
  type ResultCursor,
  type Row,
  SourceError,
} from "@mixto/connectors";
import { AppError } from "@mixto/core";
import type { Client, Connection, QueryArrayConfig, QueryConfig, Submittable } from "pg";
import Cursor from "pg-cursor";
import {
  CONNECT_TIMEOUT_MS,
  cancelBackend,
  connectClient,
  dispose,
  FLOAT_DIGITS,
  lostConnection,
  type PostgresSettings,
  resolveEndpoint,
  untilAborted,
} from "./connection";
import { sqlStateOf, toSourceError } from "./errors";
import { reachesServer, SERVER_ACCESS_SQL, serverAccessError } from "./server-access";
import {
  columnsOf,
  commonTypeOfOid,
  createRowConverter,
  paramText,
  RAW_TEXT_TYPES,
  type ResultField,
} from "./values";

/** Cuánto se espera a que el servidor suelte lo que tenía antes de dar la conexión por perdida. */
const RELEASE_TIMEOUT_MS = 5000;

type Text = string | null;

export interface PostgresSession {
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  estimate(request: EstimateRequest, call: CallOptions): Promise<Estimate>;
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  close(): Promise<void>;
}

/** Espera una promesa un tiempo; si no llega, falla. Para lo que no debe colgar a nadie. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("The server did not answer in time")), ms).unref();
    }),
  ]);
}

/** El plazo más largo que el servidor acepta, en milisegundos (casi 25 días). */
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

/** El plazo de una estimación: el plan no ejecuta la consulta, pero tampoco corre sin plazo. */
const ESTIMATE_TIMEOUT_MS = 30_000;

/**
 * El plazo como lo acepta el servidor: un entero de milisegundos, de 1 al tope. Uno más largo se
 * recorta al tope (escrito tal cual, el servidor rechazaría la transacción). Sin tiempo, o sin un
 * número, queda en el mínimo: un llamado nunca corre sin plazo.
 */
function serverTimeout(timeoutMs: number): number {
  if (Number.isNaN(timeoutMs)) return 1;
  return Math.min(MAX_STATEMENT_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)));
}

/**
 * El plazo de transacción de la fuente (`transaction_timeout`, desde la versión 17), leído al
 * abrir la sesión, antes de que corra ninguna consulta.
 */
export interface TransactionTimeout {
  /** ¿Lo tiene el servidor? Si no lo tiene, la sesión no lo nombra: el servidor lo rechazaría. */
  readonly exists: boolean;
  /** El que puso quien administra la fuente, en milisegundos. 0 es que no puso ninguno. */
  readonly ms: number;
}

/**
 * Lo que la sesión lee de la fuente al abrir: su plazo de transacción y cuánto texto muestra de
 * lo que corre cada conexión.
 */
interface SourceSettings {
  readonly transaction: TransactionTimeout;
  /** Cuántos bytes de lo que corre muestra el servidor en `pg_stat_activity`. */
  readonly shownBytes: number;
}

/**
 * Los dos ajustes, en su unidad de base (milisegundos y bytes). Sin la fila de
 * `transaction_timeout`, el servidor no lo tiene.
 */
const SOURCE_SETTINGS_SQL = `
select name, setting from pg_catalog.pg_settings
where name in ('transaction_timeout', 'track_activity_query_size')`;

/** Lo que muestra el servidor si no dice otra cosa (`track_activity_query_size`). */
const DEFAULT_SHOWN_BYTES = 1024;

/**
 * Mientras `transaction_timeout` vale más que 0, el servidor da por hecho que ese plazo corta
 * antes que los otros dos si es igual o menor que ellos, y no los arma. Una consulta puede
 * dejarlo así: lo sube al tope (el servidor arma ese plazo en casi 25 días) y lo baja a 1 (no lo
 * vuelve a armar). En 0, el servidor desarma ese plazo y arma siempre los otros dos. El plazo de
 * transacción que puso quien administra la fuente no se pierde: la sesión lo cuenta en el suyo
 * (`execute`, ADR 0059).
 */
function withoutTransactionTimeout(transaction: TransactionTimeout): string[] {
  return transaction.exists ? ["set local transaction_timeout = 0"] : [];
}

/**
 * Los dos plazos de lo que sigue: cuánto puede correr una sentencia y cuánto puede quedar la
 * transacción abierta sin hacer nada (si quien lee desaparece sin cerrar, el servidor cierra la
 * conexión). No fija `lock_timeout`: esperar un candado pasa siempre dentro de una sentencia, que
 * ya tiene su plazo, y uno propio solo podría alargar el que puso quien administra la fuente
 * (ADR 0059).
 */
function setTimeouts(timeoutMs: number, transaction: TransactionTimeout): string {
  const ms = serverTimeout(timeoutMs);
  return [
    ...withoutTransactionTimeout(transaction),
    `set local statement_timeout = ${ms}`,
    `set local idle_in_transaction_session_timeout = ${ms}`,
  ].join("; ");
}

/**
 * Abre la transacción de solo lectura, con el plazo que queda. Su último `select` pregunta si la
 * cuenta llega al servidor (`SERVER_ACCESS_SQL`) y de paso fija la transacción en solo lectura:
 * antes de la primera consulta, el servidor deja pasar un `set transaction read write`, y esta
 * sesión no debe dejárselo a quien escribe la consulta.
 *
 * Un cursor se planifica, por defecto, para entregar rápido las primeras filas. Aquí se leen
 * todas las que se piden: se planifica como una consulta cualquiera (`cursor_tuple_fraction`).
 */
export function beginReadOnly(timeoutMs: number, transaction: TransactionTimeout): string {
  return [
    "begin read only",
    setTimeouts(timeoutMs, transaction),
    "set local cursor_tuple_fraction = 1",
    SERVER_ACCESS_SQL,
  ].join("; ");
}

/** El cursor con que la sesión lee una consulta. Vive lo que su transacción. */
const READ_CURSOR = '"mixto_read"';

/**
 * Una consulta que la librería manda siempre como sentencia preparada, aunque no traiga valores:
 * el servidor no acepta ahí más de una sentencia.
 */
interface PreparedStatement extends QueryConfig<unknown[]> {
  readonly queryMode: "extended";
}

/**
 * Deja la consulta dentro de un cursor de la base, sin correrla todavía. Va como sentencia
 * preparada aunque no traiga valores: así el servidor rechaza un texto con más de una sentencia,
 * y lo que sigue a `for` solo puede ser una lectura.
 */
function declareRead(sql: string, values: Text[]): PreparedStatement {
  return {
    text: `declare ${READ_CURSOR} no scroll cursor for ${sql}`,
    values,
    queryMode: "extended",
  };
}

/** La copia de la consulta que va con cada lote, ya limpia. Solo la arma `activityCopy`. */
export interface ActivityCopy {
  readonly line: string;
}

/** Cuántos bytes ocupa en UTF-8 un punto de código. Uno suelto de un par vale 3, como U+FFFD. */
function utf8Bytes(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  return codePoint < 0x10000 ? 3 : 4;
}

/** Cuántas filas se piden en un lote: un entero, de 1 en adelante. */
function batchRowsOf(count: number): number {
  return Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 1;
}

/** Lo que la sesión escribe en el pedido de un lote antes de la copia de la consulta. */
function fetchHead(count: number): string {
  return `fetch forward ${batchRowsOf(count)} from ${READ_CURSOR} -- `;
}

/**
 * Cuántos bytes de la copia alcanza a mostrar el servidor en un lote de hasta `count` filas: lo
 * que muestra (`track_activity_query_size`) menos lo que la sesión escribe antes y el final del
 * texto.
 */
export function activityCopyRoom(shownBytes: number, count: number): number {
  return Math.max(0, Math.floor(shownBytes) - 1 - fetchHead(count).length);
}

/**
 * La copia de la consulta que lleva cada pedido de lote, solo para que quien administra la fuente
 * la vea en `pg_stat_activity` mientras corre. Lo que corre es el `fetch`, y sin la copia el
 * servidor muestra solo eso.
 *
 * Es texto de quien escribe la consulta. Viaja como comentario de línea (`--`) al final del
 * `fetch`, dentro de una sentencia preparada (`fetchStatements`):
 * - de la copia salen los saltos de línea (`\n` y `\r`), que terminarían el comentario, y el
 *   carácter nulo, que cortaría el pedido. Así el servidor lee el `fetch` y nada más;
 * - si algo de ella quedara igual fuera del comentario, no se ejecuta: en una sentencia preparada
 *   el servidor no acepta más de una sentencia, y lo que siga al `fetch` sin separarse es un
 *   error de sintaxis. Eso no depende de cómo lea el servidor un comentario;
 * - se recorta a `room` bytes (`activityCopyRoom`), sin partir un carácter. Mandar más no se
 *   vería.
 */
export function activityCopy(sql: string, room: number): ActivityCopy {
  const available = Math.max(0, Math.floor(room));
  let used = 0;
  let end = 0;
  for (const char of sql) {
    const size = utf8Bytes(char.codePointAt(0) ?? 0);
    if (used + size > available) break;
    used += size;
    end += char.length;
  }
  return { line: sql.slice(0, end).replace(/[\n\r\0]/g, " ") };
}

/** La codificación con que se piden y se leen todos los textos: la que la librería decodifica. */
export const READ_ENCODING = "UTF8";

/**
 * Un ajuste de la sesión del que depende cómo escribe el servidor los valores de una fila, y que
 * la consulta puede cambiar mientras corre.
 */
export interface PinnedSetting {
  readonly name: string;
  /** El valor que fija la sesión, escrito como lo dice el servidor en un `show`. */
  readonly value: string;
  /** Qué le pasaría al resultado con otro valor. Va en el mensaje de la fuente. */
  readonly harm: string;
}

/**
 * Los ajustes que cada pedido de lote fija antes del `fetch` y lee después. Son los que, cambiados,
 * entregan un valor distinto del que hay en la fuente sin dar error:
 *
 * - `client_encoding`: la librería lee siempre UTF-8, y con otra codificación el texto llega mal
 *   decodificado.
 * - `extra_float_digits`: de 0 para abajo el servidor redondea los decimales de punto flotante al
 *   escribirlos (`123456.789` sale como `100000`).
 *
 * Lo demás que la sesión pide al abrirse (`DateStyle`, `bytea_output`) da error en el conversor si
 * la consulta lo cambia, y `TimeZone` no cambia el instante que llega: no van aquí.
 *
 * El orden importa solo para leer lo que contesta el pedido (`BatchPlan.reads`).
 */
export const PINNED_SETTINGS: readonly PinnedSetting[] = [
  { name: "client_encoding", value: READ_ENCODING, harm: "its text would be read wrongly" },
  {
    name: "extra_float_digits",
    value: String(FLOAT_DIGITS),
    harm: "its floating point numbers would lose digits",
  },
];

/**
 * Fija un ajuste para lo que sigue. Va antes del `fetch`. Con la codificación, así el servidor lee
 * la copia de la consulta (que va en el `fetch`) y escribe el `RowDescription` con ella. Con los
 * dos, así el lote no sale con lo que haya dejado un plan que la consulta cambió al armarse,
 * ni depende de que la fuente haya tomado lo que la sesión pidió al conectar.
 */
const pinSetting = (setting: PinnedSetting): string =>
  `set local ${setting.name} = '${setting.value}'`;

/**
 * Lee un ajuste después del `fetch`. Es `show` y no `current_setting(…)`: un `show` no resuelve
 * ningún nombre, y la consulta puede cambiar el `search_path` de la transacción.
 */
const showSetting = (setting: PinnedSetting): string => `show ${setting.name}`;

/**
 * El pedido de un lote: sus sentencias en orden y cuáles son las que importan. El resto fija
 * plazos y ajustes y no entrega nada.
 */
export interface BatchPlan {
  readonly statements: readonly string[];
  /** La posición del `fetch`, la única sentencia que entrega filas y se describe. */
  readonly fetch: number;
  /**
   * La posición de la sentencia que lee cada ajuste después del `fetch`, en el orden de
   * `PINNED_SETTINGS`.
   */
  readonly reads: readonly number[];
}

/**
 * Las sentencias del pedido de un lote, en orden. Cada una va como sentencia preparada, y todas
 * en un solo pedido (`BatchRequest`).
 *
 * - Las primeras fijan los ajustes de `PINNED_SETTINGS` (`pinSetting`).
 * - Después va el `fetch`, con la copia de la consulta como comentario al final
 *   (`activityCopy`): la sesión no escribe nada después del texto de la persona.
 * - Después se lee cada ajuste (`showSetting`), sin que corra nada de la consulta entre el
 *   `fetch` y estas lecturas. El servidor corre el `fetch` entero y recién entonces escribe sus
 *   filas (pasa cada valor a texto y lo convierte a la codificación del cliente), así que todas
 *   las filas del lote salen con los valores que estas lecturas devuelven.
 * - Las que siguen vuelven a fijar el plazo de la transacción sin hacer nada: el servidor lo toma
 *   del valor que hay cuando termina de contestar el pedido, y la consulta lo pudo cambiar
 *   mientras corría el lote (a él o a `transaction_timeout`).
 *
 * El plazo de la sentencia se fija antes, en otro pedido (`setTimeouts`): el servidor arma el
 * plazo del `fetch` cuando empieza a leerlo, con el valor que haya en ese momento, y ahí la
 * consulta todavía no corrió (las sentencias que van antes en este pedido son de la sesión).
 */
export function fetchStatements(
  count: number,
  timeoutMs: number,
  transaction: TransactionTimeout,
  copy: ActivityCopy,
): BatchPlan {
  const fetch = PINNED_SETTINGS.length;
  return {
    statements: [
      ...PINNED_SETTINGS.map(pinSetting),
      `${fetchHead(count)}${copy.line}`,
      ...PINNED_SETTINGS.map(showSetting),
      ...withoutTransactionTimeout(transaction),
      `set local idle_in_transaction_session_timeout = ${serverTimeout(timeoutMs)}`,
    ],
    fetch,
    reads: PINNED_SETTINGS.map((_, index) => fetch + 1 + index),
  };
}

/** Lo que entrega un lote: sus filas como texto, los campos que describe el resultado y los ajustes. */
interface Fetched {
  readonly rows: Text[][];
  readonly fields: ResultField[];
  /**
   * Lo que dijo el servidor de cada ajuste después del `fetch`, en el orden de `BatchPlan.reads`:
   * los valores con que escribió las filas.
   */
  readonly settings: readonly string[];
}

/**
 * El pedido de un lote: varias sentencias preparadas, una detrás de otra, y un solo cierre
 * (`Sync`). El servidor las corre en orden y contesta una vez. Si una falla, se salta las que
 * siguen, igual que en un pedido simple.
 *
 * Va así, y no como un pedido simple con varias sentencias, porque la del `fetch` lleva texto de
 * quien escribe la consulta: en una sentencia preparada el servidor no acepta más de una sentencia.
 * Y va en un solo pedido, y no en varios, por dos razones: el plazo ocioso tiene que quedar fijado
 * antes de que el servidor se ponga a esperar (entre dos pedidos esperaría con el que puso la
 * consulta), y los ajustes se leen en el mismo pedido que el `fetch`, sin nada de la consulta
 * entre el `fetch` y sus lecturas.
 *
 * La librería le pasa a este objeto lo que contesta el servidor, como hace con su propio cursor.
 */
export class BatchRequest implements Submittable {
  /**
   * Lo que contestó el `fetch` y los ajustes que se leyeron después, cuando el servidor termina
   * el pedido. Queda sin valor si el pedido no corrió como se mandó (no contestó un `fetch`, no
   * contestó alguno de los ajustes, o no llegó hasta la última sentencia): tomar eso por un lote
   * vacío terminaría la lectura corta y sin error.
   */
  readonly answer: Promise<Fetched | undefined>;
  readonly #plan: BatchPlan;
  readonly #rows: Text[][] = [];
  #fields: ResultField[] = [];
  /**
   * Lo que contestó cada sentencia que lee un ajuste, por su posición: las filas que trajo y si
   * terminó como un `show`. Solo vale si trajo una fila, una vez, y con texto.
   */
  readonly #reads: Map<number, { readonly values: Text[]; shown: boolean }>;
  /** Cuántas sentencias terminó el servidor, y si la del `fetch` fue la pedida. */
  #completed = 0;
  #fetched = false;
  #settle: { resolve(value: Fetched | undefined): void; reject(error: unknown): void } | undefined;

  constructor(plan: BatchPlan) {
    this.#plan = plan;
    this.#reads = new Map(plan.reads.map((position) => [position, { values: [], shown: false }]));
    this.answer = new Promise((resolve, reject) => {
      this.#settle = { resolve, reject };
    });
  }

  submit(connection: Connection): void {
    // Todo sale en una sola escritura, con el cierre al final.
    connection.stream.cork();
    try {
      this.#plan.statements.forEach((text, index) => {
        connection.parse({ name: "", text, types: [] }, true);
        connection.bind({}, true);
        // Solo el `fetch` entrega filas de la consulta: es el único del que se pide la descripción.
        if (index === this.#plan.fetch) connection.describe({ type: "P" }, true);
        connection.execute({}, true);
      });
      connection.sync();
    } finally {
      connection.stream.uncork();
    }
  }

  handleRowDescription(message: { fields: ResultField[] }): void {
    this.#fields = message.fields;
  }

  /** Las filas llegan antes de que el servidor termine su sentencia: `#completed` dice de cuál son. */
  handleDataRow(message: { fields: Text[] }): void {
    if (this.#completed === this.#plan.fetch) this.#rows.push(message.fields);
    else this.#reads.get(this.#completed)?.values.push(message.fields[0] ?? null);
  }

  handleCommandComplete(message: { text: string }): void {
    if (this.#completed === this.#plan.fetch) this.#fetched = /^FETCH\b/.test(message.text);
    const read = this.#reads.get(this.#completed);
    if (read) read.shown = /^SHOW\b/.test(message.text);
    this.#completed += 1;
  }

  /** Una sentencia vacía no cuenta como terminada: el pedido no corrió como se mandó. */
  handleEmptyQuery(): void {}

  /** El `fetch` se pide sin tope de filas: el servidor no lo deja a medias. */
  handlePortalSuspended(): void {}

  /** Esta sesión solo entrega filas: una copia hacia adentro se rechaza ahí mismo. */
  handleCopyInResponse(connection: { sendCopyFail(message: string): void }): void {
    connection.sendCopyFail("This session only reads rows");
  }

  handleCopyData(): void {}

  handleError(error: unknown): void {
    this.#settle?.reject(error);
    this.#settle = undefined;
  }

  handleReadyForQuery(): void {
    const settings: string[] = [];
    for (const position of this.#plan.reads) {
      const read = this.#reads.get(position);
      const [value] = read?.values ?? [];
      if (read?.shown === true && read.values.length === 1 && typeof value === "string") {
        settings.push(value);
      }
    }
    const ran =
      this.#fetched &&
      this.#completed === this.#plan.statements.length &&
      settings.length === this.#plan.reads.length;
    this.#settle?.resolve(ran ? { rows: this.#rows, fields: this.#fields, settings } : undefined);
    this.#settle = undefined;
  }
}

/**
 * Lo que un cursor de la base no acepta (lo que no es una lectura: `delete`, `set`, `copy`,
 * `show`, dos sentencias) el servidor lo rechaza como mal escrito, o como algo que un cursor no
 * sabe hacer (un `with` que escribe).
 */
function notInACursor(error: unknown): boolean {
  const state = sqlStateOf(error);
  return state === "42601" || state === "0A000";
}

/**
 * La consulta dejó cambiado un ajuste con el que el servidor escribe las filas: lo que llegó no es
 * lo que hay en la fuente. El mensaje nombra el ajuste y su valor, que son de la sesión: nada de
 * la consulta ni de sus filas.
 */
function settingChanged(setting: PinnedSetting): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage: `The query changed ${setting.name}, so ${setting.harm}: it has to stay in ${setting.value}`,
  });
}

function timedOut(): SourceError {
  return new SourceError("timeout", "The source took too long");
}

/** Lo que corrió sin fallar, pero no es una lectura que se pueda entregar por lotes. */
function notARead(): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage:
      "Only a read can run here: a query that fits in a cursor (select, with, values or table)",
  });
}

/**
 * El cursor de la librería, más lo que le falta para una copia (`COPY`). La librería le avisa al
 * resultado en curso cuando el servidor contesta con una copia en vez de filas, y su cursor no
 * tiene con qué recibir el aviso: el error salta fuera de todo llamado y tumba el proceso entero.
 * Esta sesión solo entrega filas, así que una copia hacia afuera se avisa a quien abrió el cursor
 * (que la corta) y una hacia adentro se rechaza ahí mismo.
 */
class ReadCursor extends Cursor<Text[]> {
  /** Se llama una vez, con el primer trozo de una copia hacia afuera. */
  onCopy: (() => void) | undefined;

  handleCopyData(): void {
    const notify = this.onCopy;
    this.onCopy = undefined;
    notify?.();
  }

  handleCopyInResponse(connection: { sendCopyFail(message: string): void }): void {
    connection.sendCopyFail("This session only reads rows");
  }
}

function copyRefused(): SourceError {
  return new SourceError("syntax", "The source could not run the query", {
    sourceMessage: "COPY is not supported: a query has to return rows",
  });
}

/** Lee hasta `count` filas del cursor. Devuelve también los campos que describe el resultado. */
function readRows(
  cursor: ReadCursor,
  count: number,
): Promise<{ rows: Text[][]; fields: ResultField[] }> {
  return new Promise((resolve, reject) => {
    cursor.read(count, (error, rows, result: { fields: ResultField[] } | undefined) => {
      // Un cursor que ya terminó contesta sin resultado: no quedan filas ni campos que decir.
      if (error) reject(error);
      else resolve({ rows, fields: result?.fields ?? [] });
    });
  });
}

/**
 * Una consulta de catálogo o de estimación: filas como texto, en el orden de las columnas. Va
 * siempre como sentencia preparada, también sin valores: así el servidor no acepta más de una
 * sentencia (con el pedido simple, `explain … ; rollback; …` saldría de la transacción).
 */
function textQuery(client: Client, text: string, values: unknown[] = []) {
  const query: PreparedStatement & QueryArrayConfig<unknown[]> = {
    text,
    values,
    rowMode: "array",
    types: RAW_TEXT_TYPES,
    queryMode: "extended",
  };
  return client.query<Text[]>(query);
}

/**
 * Lee los ajustes de la fuente que la sesión necesita. Corre al abrir, antes de cualquier
 * consulta: lo que lee es lo que puso quien administra la fuente (para la cuenta, la base o el
 * servidor). Se espera lo mismo que al conectar: es parte de abrir la sesión.
 */
async function sourceSettingsOf(client: Client, signal: AbortSignal): Promise<SourceSettings> {
  const found = await untilAborted(
    withTimeout(textQuery(client, SOURCE_SETTINGS_SQL), CONNECT_TIMEOUT_MS),
    signal,
  );
  const settings = new Map(found.rows.map(([name, setting]) => [name, Number(setting)]));
  const transactionMs = settings.get("transaction_timeout");
  const shownBytes = settings.get("track_activity_query_size");
  return {
    transaction:
      transactionMs === undefined
        ? { exists: false, ms: 0 }
        : {
            exists: true,
            ms: Number.isFinite(transactionMs) && transactionMs > 0 ? transactionMs : 0,
          },
    shownBytes:
      shownBytes !== undefined && Number.isFinite(shownBytes) && shownBytes > 0
        ? shownBytes
        : DEFAULT_SHOWN_BYTES,
  };
}

const RELATION_KINDS = "'r','p','v','m','f'";
/** Los esquemas del sistema: el catálogo no los lista. */
const USER_SCHEMA = "n.nspname <> 'information_schema' and n.nspname !~ '^pg_'";

/**
 * Lo que la credencial puede leer. Cuenta también el permiso dado columna por columna: una tabla
 * de la que solo se pueden leer algunas columnas se lista, con esas columnas y no las otras.
 */
const RESOURCES_SQL = `
select n.nspname, c.relname, c.relkind::text, c.reltuples::float8::text,
       obj_description(c.oid, 'pg_class'), c.oid::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in (${RELATION_KINDS}) and ${USER_SCHEMA}
  and has_schema_privilege(n.oid, 'USAGE') and has_any_column_privilege(c.oid, 'SELECT')
order by n.nspname, c.relname
limit $1`;

const COLUMNS_SQL = `
select a.attrelid::text, a.attname, a.atttypid::int4::text,
       format_type(a.atttypid, a.atttypmod), (not a.attnotnull)::text
from pg_attribute a
where a.attrelid = any($1::text[]::oid[]) and a.attnum > 0 and not a.attisdropped
  and has_column_privilege(a.attrelid, a.attnum, 'SELECT')
order by a.attrelid, a.attnum`;

function kindOf(relkind: string): CatalogResource["kind"] {
  if (relkind === "r" || relkind === "p") return "table";
  if (relkind === "v" || relkind === "m") return "view";
  return "other";
}

export async function openPostgresSession(
  settings: PostgresSettings,
  context: ConnectorContext,
): Promise<PostgresSession> {
  const endpoint = await resolveEndpoint(settings, context);
  const client = await connectClient(settings, endpoint, context.signal);

  let closed = false;
  let busy = false;
  let broken: unknown;
  /** Lo que hay que soltar cuando se cierra la sesión con un resultado abierto. */
  let releaseOpenResult: (() => Promise<void>) | undefined;

  // El estado de la sesión ya existe cuando se empieza a escuchar: la conexión puede caerse
  // mientras se leen los ajustes de la fuente, y este aviso llega fuera de todo llamado.
  client.on("error", (error) => {
    broken = error;
  });
  const { transaction, shownBytes } = await sourceSettingsOf(client, context.signal).catch(
    (error: unknown) => {
      dispose(client);
      throw context.signal.aborted ? error : toSourceError(error);
    },
  );
  /**
   * El plazo de un llamado, como lo cuenta la sesión: el que se pide, pero nunca más largo que el
   * plazo de transacción que puso quien administra la fuente. La sesión desarma ese plazo en el
   * servidor (`withoutTransactionTimeout`) y lo sigue cumpliendo con los suyos.
   */
  const callTimeout = (timeoutMs: number): number => {
    const ms = serverTimeout(timeoutMs);
    return transaction.ms > 0 ? Math.min(ms, transaction.ms) : ms;
  };

  const enter = (call: CallOptions): void => {
    if (closed) throw new AppError("internal", "The session is closed");
    if (busy) throw new AppError("internal", "The session is busy with another call");
    if (broken !== undefined) throw lostConnection();
    call.signal.throwIfAborted();
    busy = true;
  };

  const lose = (): void => {
    broken ??= new Error("The connection was dropped");
    dispose(client);
  };

  /**
   * Corre algo contra el servidor. Si se cancela mientras corre, le pide al servidor que lo corte
   * y espera a que eso ocurra antes de seguir, para que el corte no le caiga a lo que viene
   * después.
   */
  const guarded = async <T>(call: CallOptions, work: () => Promise<T>): Promise<T> => {
    let cutting: Promise<void> | undefined;
    const onAbort = () => {
      const processId: unknown = Reflect.get(client, "processID");
      cutting = cancelBackend(
        settings,
        endpoint,
        typeof processId === "number" ? processId : 0,
      ).then((cut) => {
        if (!cut) lose();
      });
    };
    call.signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await work();
    } catch (error) {
      if (call.signal.aborted) throw call.signal.reason;
      throw toSourceError(error);
    } finally {
      call.signal.removeEventListener("abort", onAbort);
      if (cutting) await cutting;
    }
  };

  /**
   * Abre la transacción de una consulta. Con una cuenta que llega al servidor falla aquí, antes
   * de que corra nada de la consulta: quien llama deshace la transacción.
   */
  const begin = async (call: CallOptions, timeoutMs: number): Promise<void> => {
    const answers: unknown = await guarded(call, () =>
      client.query(beginReadOnly(timeoutMs, transaction)),
    );
    // Varias sentencias en un pedido: la librería contesta una respuesta por cada una.
    const last: unknown = Array.isArray(answers) ? answers.at(-1) : undefined;
    const rows: unknown = last && typeof last === "object" ? Reflect.get(last, "rows") : undefined;
    if (reachesServer(Array.isArray(rows) ? rows[0] : undefined)) {
      throw serverAccessError(settings.database);
    }
  };

  /** Una transacción de solo lectura con el plazo que queda, que siempre termina deshaciéndose. */
  const readOnly = async <T>(
    call: CallOptions,
    timeoutMs: number,
    work: () => Promise<T>,
  ): Promise<T> => {
    try {
      await begin(call, callTimeout(timeoutMs));
      return await work();
    } finally {
      // Con la conexión perdida no queda nada que deshacer.
      if (broken === undefined) {
        await withTimeout(client.query("rollback"), RELEASE_TIMEOUT_MS).catch(lose);
      }
    }
  };

  return {
    async introspect(request, call) {
      enter(call);
      try {
        return await guarded(call, async () => {
          const found = await textQuery(client, RESOURCES_SQL, [request.maxResources + 1]);
          const truncated = found.rows.length > request.maxResources;
          const rows = found.rows.slice(0, request.maxResources);
          const columns = new Map<string, ColumnInfo[]>();
          if (rows.length > 0) {
            const oids = rows.map((row) => row[5] ?? "");
            const described = await textQuery(client, COLUMNS_SQL, [oids]);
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
            const [schema, name, relkind, tuples, description, oid] = row;
            const estimated = tuples === null || tuples === undefined ? -1 : Number(tuples);
            return {
              path: [schema ?? "", name ?? ""],
              kind: kindOf(relkind ?? ""),
              columns: columns.get(oid ?? "") ?? [],
              ...(description === null || description === undefined ? {} : { description }),
              // -1 es lo que dice la fuente de una tabla que nunca analizó.
              ...(Number.isFinite(estimated) && estimated >= 0
                ? { rowCount: Math.round(estimated) }
                : {}),
            };
          });
          return { resources, truncated };
        });
      } finally {
        busy = false;
      }
    },

    async estimate(request, call) {
      enter(call);
      try {
        return await readOnly(call, ESTIMATE_TIMEOUT_MS, () =>
          guarded(call, async () => {
            const plan = await textQuery(
              client,
              `explain (format json) ${request.sql}`,
              request.params.map(paramText),
            );
            return estimateOf(plan.rows[0]?.[0]);
          }),
        );
      } finally {
        busy = false;
      }
    },

    async execute(request, call) {
      enter(call);
      const { limits } = request;
      // El plazo corre desde aquí. El servidor lo recibe antes de cada lote, con lo que queda, y
      // sin tiempo no se le pide nada más.
      const deadline = performance.now() + callTimeout(limits.timeoutMs);
      const batchRows = Math.max(1, limits.maxBatchRows);
      const copy = activityCopy(request.sql, activityCopyRoom(shownBytes, batchRows));
      const left = (): number => {
        const ms = Math.floor(deadline - performance.now());
        if (ms < 1) throw timedOut();
        return ms;
      };
      let released = false;
      const release = async (): Promise<void> => {
        if (released) return;
        released = true;
        releaseOpenResult = undefined;
        try {
          // Deshacer la transacción cierra su cursor y todo lo que la consulta fijó en ella. Con
          // la conexión perdida no queda nada que deshacer: el servidor ya no contesta.
          if (broken === undefined) await withTimeout(client.query("rollback"), RELEASE_TIMEOUT_MS);
        } catch {
          lose();
        } finally {
          busy = false;
        }
      };

      /** Pide el lote siguiente, con los plazos fijados de nuevo justo antes. */
      const readBatch = async (count: number): Promise<Fetched> => {
        try {
          return await guarded(call, async () => {
            await client.query(setTimeouts(left(), transaction));
            // Cancelado entre los dos pedidos: el servidor no tiene nada que cortar todavía, y
            // el lote no debe salir.
            call.signal.throwIfAborted();
            const fetched = await client.query(
              new BatchRequest(fetchStatements(count, left(), transaction, copy)),
            ).answer;
            if (fetched === undefined) throw lostConnection();
            // Las filas salieron con los ajustes que dice el servidor ahora: con otra codificación
            // vendrían mal decodificadas, y con menos dígitos, redondeadas. Las dos, sin error.
            PINNED_SETTINGS.forEach((setting, index) => {
              if (fetched.settings[index] !== setting.value) throw settingChanged(setting);
            });
            return fetched;
          });
        } catch (error) {
          // Un lote que falla deja la transacción abortada: se deshace ya, y no cuando quien lee
          // cierre, para que no quede esperando con el plazo que haya puesto la consulta.
          await release();
          throw error;
        }
      };

      /**
       * Lo que no cabe en un cursor corre una sola vez, en una transacción de solo lectura nueva
       * y con el plazo que queda, para que el servidor diga por qué no es una lectura: una
       * escritura sale como `permission`, algo mal escrito como `syntax`. Nunca entrega filas ni
       * pide un segundo lote: todo lo que hace corre dentro de ese único plazo.
       */
      const runOnceAndRefuse = async (values: Text[]): Promise<never> => {
        await guarded(call, () => client.query("rollback"));
        await begin(call, left());
        const once = client.query(
          new ReadCursor(request.sql, values, { rowMode: "array", types: RAW_TEXT_TYPES }),
        );
        // Una copia hacia afuera no se puede rechazar a medias: solo se corta soltando la
        // conexión. Después de eso el cursor de la librería puede no avisar nunca que terminó,
        // así que la lectura pendiente se rechaza desde aquí.
        const copying = new Promise<never>((_, reject) => {
          once.onCopy = () => {
            lose();
            reject(copyRefused());
          };
        });
        copying.catch(() => {});
        await guarded(call, () => Promise.race([readRows(once, 1), copying]));
        // Corrió sin fallar, así que no es una lectura: se suelta lo que haya quedado abierto.
        await withTimeout(once.close(), RELEASE_TIMEOUT_MS).catch(lose);
        throw notARead();
      };

      try {
        let delivered = 0;
        const wanted = () => Math.max(1, Math.min(batchRows, limits.maxRows - delivered));
        const values = request.params.map(paramText);
        await begin(call, left());
        const declared = await guarded(call, async () => {
          try {
            await client.query(declareRead(request.sql, values));
            return true;
          } catch (error) {
            if (notInACursor(error)) return false;
            throw error;
          }
        });
        if (!declared) await runOnceAndRefuse(values);
        let asked = wanted();
        const first = await readBatch(asked);
        const columns = columnsOf(first.fields);
        const convert = createRowConverter(columns);

        async function* batches(): AsyncGenerator<readonly Row[]> {
          let { rows } = first;
          for (;;) {
            if (rows.length === 0) return;
            delivered += rows.length;
            yield rows.map(convert);
            // Menos filas que las pedidas: no hay más.
            if (delivered >= limits.maxRows || rows.length < asked) return;
            call.signal.throwIfAborted();
            asked = wanted();
            rows = (await readBatch(asked)).rows;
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
      if (releaseOpenResult) await releaseOpenResult();
      dispose(client);
    },
  };
}

/** Lo que dice el plan del servidor: cuántas filas y cuántos bytes calcula que va a mover. */
function estimateOf(planText: Text | undefined): Estimate {
  const parsed: unknown = planText === null || planText === undefined ? null : JSON.parse(planText);
  const first: unknown = Array.isArray(parsed) ? parsed[0] : undefined;
  const plan: unknown =
    first !== null && typeof first === "object" ? Reflect.get(first, "Plan") : undefined;
  const number = (key: string): number | undefined => {
    const value: unknown =
      plan !== null && typeof plan === "object" ? Reflect.get(plan, key) : undefined;
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  };
  const rows = number("Plan Rows");
  const width = number("Plan Width");
  return {
    ...(rows === undefined ? {} : { rows: Math.round(rows) }),
    ...(rows === undefined || width === undefined ? {} : { bytesRead: Math.round(rows * width) }),
  };
}
