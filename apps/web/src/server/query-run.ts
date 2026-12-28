/**
 * Ejecutar una consulta: los nueve pasos del motor (ADR 0031), del lado de la app.
 *
 * 1. Resolver: qué texto y qué parámetros corren, sobre qué conexión. Una consulta suelta los
 *    trae en la petición; un dataset, su versión publicada o el borrador de quien pide.
 * 2. Validar parámetros: tipos, valores por defecto y validaciones (`@mixto/query`). Además, el
 *    filtro de solo lectura sobre la consulta ya armada, sin valores.
 * 3. Autorizar: `can` antes de todo lo demás. Hoy toda ejecución pide `query.edit`; las
 *    páginas (F2) suman la suya. Después, el acceso a datos (ADR 0032): la versión publicada
 *    de un dataset corre con la decisión de acceso de quien pide; una consulta suelta o un
 *    borrador son SQL libre, y solo corren para quien ve toda la conexión.
 * 4. Llave: la huella de los valores, de las variables de contexto que la consulta usa y del
 *    acceso de quien pide, firmada con una llave del servidor. Va al historial; la caché
 *    (tarea 10) la reutiliza.
 * 5. Caché (tarea 10, ADR 0041): solo la versión publicada de un dataset, con la política que
 *    rija. Un resultado vigente se entrega sin tocar la fuente; si no hay, una sola instancia lo
 *    calcula y las demás esperan (`query-run-cache.ts`). Todo lo demás corre como antes.
 * 6-8. Estimar, ejecutar con límites y normalizar (`executeQuery` de `@mixto/query`), sobre una
 *    sesión que abre la bóveda (`openConnectionSession`) con el conector envuelto.
 * 9. Guardar y registrar: una fila en `query_run` por cada ejecución autorizada, haya salido
 *    bien o no, y una línea en el registro. Ninguna de las dos lleva valores ni filas; la falla
 *    de la fuente va completa (`toSourceErrorData`), salvo con una política de por medio.
 *
 * El mensaje original de la fuente sale en la respuesta solo a quien puede editar la consulta
 * y, si el dataset tiene política, además ve toda la conexión: ese mensaje puede repetir un
 * valor de una fila que la persona no recibe. Por lo mismo, cuando hay una política de por
 * medio (la del dataset que corre o, en el SQL libre, alguna de su conexión) ese mensaje no se
 * guarda en el historial ni en el registro: ahí queda la clase del error y el mensaje fijo del
 * conector, y quien ve toda la conexión lo lee en la respuesta al volver a ejecutar.
 *
 * Este es el único camino que ejecuta una consulta contra una fuente. Toda superficie nueva
 * (páginas, exploración, agente, exportación, envíos, precalentado) llama a `runQuery` con el
 * actor de la persona, y así hereda el acceso a datos sin volver a escribirlo.
 *
 * La cola de consultas largas (tarea 11, `query-jobs.ts`) también: guarda lo resuelto al pedir
 * (`checkRunRequest`, que ya decide el acceso), y al correr vuelve a decidir con quien pidió.
 * Una fuente que lanza trabajos le entrega al motor la sesión de la que recoge (`QueryDriver`),
 * no las filas. Y el resultado guardado lleva la huella de la decisión (`AccessStamp`): quien lo
 * entrega después pregunta `sameAccessToday` y, si la regla cambió, no lo entrega.
 */
import { createHash, createHmac } from "node:crypto";
import {
  type AnyConnector,
  type Capability,
  type CommonType,
  type ConnectorNetwork,
  type ConnectorRegistry,
  type ConnectorSession,
  type JobTicket,
  quoteIdentifier,
  type Row,
  type SqlDialect,
  sourceErrorClass,
  toSourceErrorData,
} from "@mixto/connectors";
import {
  type AccessDecision,
  type Actor,
  AGENT_SUMMARY_INITIAL,
  type AgentAnswer,
  type AgentExtremes,
  type AgentOutputLevel,
  type AgentOutputPolicy,
  AppError,
  accessKey,
  agentOutputCovers,
  assertCan,
  can,
  checkQueryParameters,
  type DatasetColumn,
  type DatasetReference,
  isAppError,
  isUuid,
  type Logger,
  type QueryParameter,
  queryParameterOf,
  type ResourceFor,
  type SavedCopyInputs,
  type SecretBox,
  uuidv7,
} from "@mixto/core";
import {
  connection,
  type Database,
  dataset,
  datasetCopy,
  findActor,
  page,
  pageVersion,
  type QueryOrigin,
  type QueryRunOrigin,
  queryRun,
  recordAudit,
} from "@mixto/db";
import { isStoreMissingTable, type MaterializationStore, type SessionOwner } from "@mixto/platform";
import {
  assertReadOnly,
  CLOSE_GRACE_MS,
  type CompiledQuery,
  closeWithin,
  compileShapeQuery,
  executeQuery,
  type LowerLimits,
  narrowLimits,
  type PreparedQuery,
  type PushdownQuery,
  parseTemplate,
  passReadConfirmation,
  prepareQuery,
  type QueryLimits,
  type QueryResult,
  type ReadConfirmation,
  type ReadConfirmationPassed,
  type ResultStream,
  rowPrefilter,
  rowsHeldBack,
  type StreamStats,
  sourceRowLimit,
  streamQuery,
  type TruncatedBy,
  type TypedParameter,
  typedParameters,
  withinTime,
  withoutSeparator,
} from "@mixto/query";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { openConnectionSession, sealedSecretsStamp } from "./connection-vault";
import {
  assertFullConnectionAccess,
  type DataReader,
  datasetAccessDecision,
  hasFullConnectionAccess,
} from "./data-access";
import {
  assertSeesSources,
  type ChainSource,
  chainAgentPolicy,
  chainReading,
  chainStamp,
  chainStatement,
} from "./dataset-chain";
import { observeResultSchema } from "./dataset-schema";
import { resolveDataset } from "./datasets";
import { versionDeclaresModel } from "./page-models";
import { type QueryCacheDeps, storeStamp } from "./query-cache";
import { currentConnectionStamp, queryContextOf } from "./query-context";
import { QueryRefreshSkipped } from "./query-refresh-skipped";
import {
  peekCache,
  planCache,
  type RefreshQueue,
  type RefreshState,
  refreshInCache,
  serveFromCache,
  storeInCache,
} from "./query-run-cache";
import { acquireSlot, type Slot, type SlotPolicy, slotPolicyFor } from "./query-slots";
import {
  copyBlockers,
  copyContext,
  copyFingerprint,
  copyStatement,
  copyTableOf,
  isLate,
  type SavedCopy,
  savedBlockedError,
  savedPlaceOf,
  savedStateOf,
} from "./saved-copy";

export interface QueryRunDeps {
  db: Database;
  box: SecretBox;
  registry: ConnectorRegistry;
  network: ConnectorNetwork;
  logger: Logger;
  /**
   * El almacén de materialización. Con él se consultan las conexiones de fuentes que no ejecutan
   * SQL (archivos): sus filas viven ahí. Sin él, esas conexiones no se pueden consultar.
   */
  store?: MaterializationStore;
  /** El techo de la instalación (`QUERY_*`). */
  limits: QueryLimits;
  /** La llave de la huella de los valores (`fingerprintKey`). */
  fingerprintKey: Uint8Array;
  /** La caché de resultados (tarea 10, ADR 0041). Sin ella, todo sale de la fuente, como antes. */
  queryCache?: QueryCacheDeps;
  /** Cuántas consultas corren a la vez por conexión: el techo de la instalación (tarea 11). */
  concurrency: SlotPolicy;
  /**
   * Se llama al soltar el lugar de una consulta, con su conexión. En modo servidor despierta a la
   * corredora de consultas largas: la activa de la señal puede estar reteniendo ese lugar (ADR
   * 0118, "Segunda ronda").
   */
  afterSlotRelease?: ((connectionId: string) => void) | undefined;
  /** El reloj. Para las pruebas. */
  now?: () => Date;
  /**
   * Quien refresca lo vencido (tarea 31, ADR 0111). Sin él, ningún dataset entrega lo vencido,
   * aunque tenga la opción encendida.
   */
  refresh?: RefreshQueue;
  /**
   * El nivel de salida hacia agentes de una conexión que no eligió el suyo
   * (`AGENT_DATA_OUTPUT_DEFAULT`, ADR 0271). Sin él, el más cerrado.
   */
  agentOutput?: AgentOutputLevel;
}

export { currentConnectionStamp, QueryRefreshSkipped, queryContextOf };

/**
 * Dónde corre una sentencia del modelo: en una conexión, o en el almacén sobre las copias guardadas
 * de los datasets que lee (ADR 0272), que pueden ser de conexiones distintas.
 */
export type ModelPlaceTarget =
  | { kind: "connection"; connectionId: string }
  | { kind: "copies"; copies: readonly { id: string; connectionId: string }[] };

/** Qué se ejecuta: un dataset, o una consulta suelta sobre una conexión. */
export type QueryRunTarget =
  | { kind: "dataset"; datasetId: string; source: "draft" | "published" }
  | {
      kind: "ad_hoc";
      connectionId: string;
      text: string;
      parameters: readonly QueryParameter[];
    }
  /** Lo que ya se resolvió y se revisó al pedir una consulta larga: es lo que corre la cola. */
  | { kind: "stored"; stored: StoredTarget }
  /**
   * Una sentencia que el motor del modelo ya armó sobre datasets publicados (ADR 0237 y 0246), de
   * una conexión o de sus copias guardadas. La decisión de acceso de quien pide va escrita dentro
   * (`access`). Solo la arma el servidor: ninguna ruta la toma de una petición.
   */
  | {
      kind: "model";
      modelId: string;
      place: ModelPlaceTarget;
      statement: CompiledQuery;
      access: AccessDecision | null;
      governed: boolean;
    };

/**
 * Lo que corre, ya resuelto. Es también lo que una consulta larga guarda al pedirse, para que la
 * cola corra lo que se revisó y con la misma decisión de acceso que el camino directo.
 */
export interface StoredTarget {
  /** `null` en un dataset que lee de otros: se lee de las copias (ADR 0275). */
  connectionId: string | null;
  text: string;
  parameters: readonly QueryParameter[];
  dataset: {
    id: string;
    version: number | null;
    /**
     * De dónde salió el texto (ADR 0032): la versión publicada corre con la política del
     * dataset; el borrador es SQL libre, y pide ver toda la conexión.
     */
    source: "draft" | "published";
    /** Solo con la versión publicada: lo que esa versión guardó, para avisar si la fuente cambió. */
    published: { versionId: string; columns: readonly DatasetColumn[] } | null;
    /** Los datasets de los que lee. Sin ellos, lee de su conexión. */
    references?: readonly DatasetReference[];
  } | null;
}

/**
 * Lo que el motor le pasa a quien conduce una fuente que lanza trabajos y los recoge después
 * (tarea 11), en vez de ejecutar él mismo.
 */
export interface DriverInput {
  session: ConnectorSession;
  capabilities: readonly Capability[];
  query: PreparedQuery;
  limits: QueryLimits;
  signal: AbortSignal | undefined;
  /** Lo que ya se gastó del tiempo al abrir la sesión. */
  elapsedMs: number;
  /**
   * El tope de filas que se le pide a la fuente al lanzar el trabajo: el mismo que pediría
   * `executeQuery` con la decisión de acceso de quien pide (sin tope si hay filtro de filas).
   */
  sourceMaxRows: number;
  /**
   * El umbral de aviso de la conexión (ADR 0090). Quien conduce lo llama con lo que la fuente
   * estimó (o `null` si no informó bytes), antes de lanzar el trabajo: lanza
   * `read_confirmation_required` si lo estimado llega al umbral y quien pide no lo aceptó.
   */
  confirmRead: (estimatedBytesRead: number | null) => void;
}

/**
 * Lo que devuelve quien conduce la fuente: la sesión de la que el motor lee el resultado, no el
 * resultado. Así lo que entrega una fuente con trabajos pasa por `executeQuery` y por la decisión
 * de acceso de quien pide, en el mismo lugar que todo lo demás (ADR 0032, "una sola puerta").
 */
export interface DrivenSession {
  session: ConnectorSession;
  capabilities: readonly Capability[];
  limits: QueryLimits;
}
export type QueryDriver = (input: DriverInput) => Promise<DrivenSession>;

/**
 * Con qué decisión corrió una consulta, para quien guarda su resultado y lo entrega después
 * (ADR 0032, "Para las tareas que siguen", tarea 11: el resultado es de esa llave de acceso, y
 * quien lo recoge pasa por la misma decisión). Si la regla cambia, nadie recibe un resultado
 * guardado que la regla nueva no le daría. No lleva valores: la decisión va como una huella
 * firmada.
 *
 * - `dataset`: la versión publicada, con la huella de la decisión (`null` si no tenía política).
 * - `connection`: SQL libre, que pidió ver toda la conexión.
 */
export type AccessStamp =
  | { kind: "dataset"; datasetId: string; key: string | null }
  | { kind: "connection"; connectionId: string };

/**
 * El precalentado (`cache: "fill"`) no tenía nada que hacer: lo guardado sigue vigente (`fresh`),
 * o la política que rige no guarda nada (`no_cache`). No es una falla ni una ejecución: no deja
 * fila en el historial (ADR 0043).
 */
export class QueryPrewarmSkipped extends Error {
  constructor(readonly reason: "fresh" | "no_cache") {
    super(`Nothing to prewarm: ${reason}`);
    this.name = "QueryPrewarmSkipped";
  }
}

/**
 * La ejecución no terminó en esta llamada y sigue en otra: el motor suelta la sesión, no anota
 * nada en el historial y no suelta el lugar de la conexión. Solo la lanza un `QueryDriver`.
 */
export class QuerySuspended extends Error {
  constructor() {
    super("The query continues in another call");
    this.name = "QuerySuspended";
  }
}

export interface QueryRunRequest {
  target: QueryRunTarget;
  /** Los valores, sin revisar. */
  params: unknown;
  /** Lo que quien pide quiere bajar de los límites. Nunca los sube. */
  limits?: LowerLimits | undefined;
  origin: QueryOrigin;
  /**
   * Solo con `origin: "agent"` (ADR 0271): qué le va a entregar quien llama al agente. Si el nivel
   * de la conexión no lo cubre, no se ejecuta ni se lee la caché. Sin decirlo se toma por filas. Es
   * una promesa de quien llama, dentro del servidor: con `aggregates` entrega solo cifras que
   * cumplen la regla que nombra (`agent-data.ts`), y la conexión no puede pedir una más estricta.
   */
  agentAnswer?: AgentAnswer | undefined;
  /**
   * La página publicada desde la que se mira (ADR 0183). Con ella, a quien no tiene `query.edit`
   * le alcanza `page.view` sobre esa página, siempre que el objetivo sea la versión publicada de un
   * dataset que la versión publicada de la página declara: el motor lo comprueba aquí, no lo cree
   * de quien llama. El acceso por fila y columna de la persona vale igual.
   */
  page?: { pageId: string } | undefined;
  /**
   * Lo que quien pide aceptó leer, si la conexión tiene umbral de aviso (ADR 0090): los bytes que
   * le mostró el rechazo `read_confirmation_required`, o `null` si aceptó sin número. Sin esto,
   * una consulta cuya estimación llega al umbral no se ejecuta. El precalentado no lo trae: no
   * hay quién confirme, corre igual y queda anotado en el historial y en la auditoría.
   */
  confirmRead?: { bytesRead: number | null } | undefined;
  /** Se activa si quien pide deja de esperar. */
  signal?: AbortSignal | undefined;
  /** El número de la ejecución, si ya lo tiene (una consulta larga usa el de su trabajo). */
  runId?: string | undefined;
  /**
   * Un lugar de la conexión que quien llama ya tomó. Sin él, el motor toma uno y lo suelta.
   * Con él, quien llama lo suelta: puede seguir ocupado entre una llamada y otra.
   */
  slot?: Slot | undefined;
  /**
   * Corre por la cola, no dentro de una petición: vale el techo de tiempo de las consultas
   * largas, y el tiempo propio de la conexión (que es el de las que esperan respuesta) no
   * se aplica. Su respuesta, además, queda guardada en la fila de la consulta larga: con una
   * política de por medio, el error que sale no lleva el mensaje de la fuente (ADR 0032).
   */
  background?: boolean | undefined;
  /** Lo que ya tardó esta ejecución en llamadas anteriores, para el historial. */
  priorMs?: number | undefined;
  /** Quien conduce una fuente que lanza trabajos. Sin él, el motor ejecuta sobre la sesión. */
  driver?: QueryDriver | undefined;
  /** Recibe la decisión con que corre, para quien guarda el resultado (`AccessStamp`). */
  onAccess?: ((stamp: AccessStamp) => void) | undefined;
  /**
   * Recibe el rótulo y el ajuste de forma y de decimales (ADR 0038, 0193) de cada columna del resultado que tiene uno
   * en la versión publicada del dataset que corrió (ADR 0183): lo pide la entrada de formas para el
   * formato de los widgets. Solo columnas que están en el resultado (una oculta no se nombra), y
   * solo al correr la versión publicada. No va en `QueryRunResponse`: esa respuesta la devuelven
   * tal cual `/queries/run` y el resultado guardado de la cola, con su esquema estricto.
   */
  onColumnSettings?: ((settings: readonly ColumnSettings[]) => void) | undefined;
  /**
   * `"off"`: esta ejecución no pasa por la caché de resultados, ni para leer ni para guardar.
   * Lo pide la cola para la que ya lanzó su trabajo en la fuente en otra llamada: lo que recoja
   * no se puede atar a la generación de invalidación de ahora (ADR 0041, "Integración con las
   * tareas 11 y 17").
   *
   * `"fill"`: lo pide el precalentado (ADR 0043). Solo calcula si no hay nada vigente bajo esta
   * llave, y entonces va por el camino de siempre (la espera compartida incluida). Si ya hay un
   * resultado vigente, o la política no guarda, lanza `QueryPrewarmSkipped` y no anota nada.
   */
  cache?: "off" | "fill" | "refresh" | undefined;
  /**
   * Solo con `cache: "refresh"` (ADR 0111): los límites con que corrió quien recibió lo vencido,
   * que son los de la llave a refrescar. Lo guardado cae bajo esa llave solo si los límites de
   * contenido de esta ejecución (filas, bytes del resultado y bytes leídos) son los mismos; si la
   * instalación los cambió entre medio, no se guarda nada (`QueryRefreshSkipped`). El tiempo no
   * cuenta: un corte por tiempo es un error, nunca un resultado a medias.
   */
  cacheKeyLimits?: QueryLimits | undefined;
  /**
   * Parámetros cuyo valor tiene que llegar a la fuente. Si alguno no entra al texto compilado (la
   * consulta no lo nombra, o va en un bloque que quedó fuera), no se ejecuta ni se lee la caché:
   * `parameter_not_applied`. Es solo para quien llama dentro del servidor (la comparación de
   * período, ADR 0162): ninguna ruta lo toma de una petición.
   */
  requireParameters?: readonly string[] | undefined;
  /**
   * Lo que la fuente hace sobre la consulta antes de entregar: filtrar, agrupar y cortar (ADR
   * 0226). La decisión de acceso de quien pide va escrita dentro, antes de agrupar, y la llave de
   * la caché la distingue. Es solo para quien llama dentro del servidor (`runShapedQuery`): ninguna
   * ruta lo toma de una petición. No vale con `background` ni con `driver`.
   */
  pushdown?: PushdownQuery | undefined;
  /**
   * Con un `pushdown` que trae fórmulas (ADR 0274): las columnas con que se revisaron, las que ya entregó
   * esta misma consulta a quien pide. Las ocultas para él las pone la versión publicada.
   */
  pushdownColumns?: QueryRunResponse["columns"] | undefined;
  /** El dialecto de quien contesta: la fuente o, con una copia guardada, el almacén. */
  onDialect?: ((dialect: SqlDialect) => void) | undefined;
}

export interface QueryRunResponse {
  runId: string;
  /** `masked` va solo en las columnas que llegan vacías por su clase (ADR 0032). */
  columns: { name: string; type: CommonType; masked?: true }[];
  rows: readonly Row[];
  truncated: boolean;
  truncatedBy: TruncatedBy | null;
  origin: "source" | "cache";
  /** Edad del resultado guardado. `null` si salió de la fuente. */
  ageSeconds: number | null;
  /** Hasta cuándo vale lo guardado. `null` si salió de la fuente o si la política no vence. */
  expiresAt: Date | null;
  durationMs: number;
  /**
   * El resultado salió de la caché ya vencido, porque el dataset pidió "servir y refrescar" (ADR
   * 0111): `ageSeconds` dice cuánto tiene y `expiresAt` cuándo venció. Falso en todo lo demás.
   */
  stale: boolean;
  /**
   * Qué pasó con el refresco que sigue a entregar lo vencido: lo lanzó esta petición, ya había uno
   * pendiente (o se intentó hace menos de un minuto) o no se pudo. `null` si no se entregó vencido.
   */
  refresh: RefreshState | null;
  /**
   * Los datos salieron de la copia guardada del dataset y no de su fuente (F4 tarea 3, ADR 0269):
   * de cuándo son, cada cuánto se espera que estén al día y si ya se pasaron. `null` en vivo.
   */
  saved: SavedReading | null;
}

export interface SavedReading {
  /** Cuándo se empezó a leer la fuente: los datos son, a lo más, de ese momento. */
  readonly readAt: Date;
  readonly expectedSeconds: number | null;
  readonly late: boolean;
}

/**
 * La copia que se iba a leer (o alguna, si eran varias) ya no está en el almacén: un refresco puso
 * otra entre que se eligió y se abrió. No es una falla de quien pide ni deja rastro: se vuelve a
 * empezar con lo que hay ahora. Con un dataset lo hace `runQuery`; con un modelo, quien le
 * preguntó, porque hay que repetir la pregunta entera y no solo una de sus sentencias.
 */
export class SavedCopyGone extends Error {
  constructor(readonly copyIds: readonly string[]) {
    super("The saved copy is no longer in the store");
    this.name = "SavedCopyGone";
  }
}

/** Con qué se resuelve la copia guardada al preparar una ejecución. */
interface SavedChoice {
  /**
   * `live`: esta ejecución va a la fuente aunque el dataset esté guardado. Lo pide el refresco, que
   * es quien hace la copia, y la que ya lanzó su trabajo en la fuente en otra llamada.
   */
  readonly mode: "copy" | "live";
  readonly avoid: ReadonlySet<string>;
}
const ANY_COPY: SavedChoice = { mode: "copy", avoid: new Set() };

/**
 * Lo que una columna del dataset dice de cómo se muestra: su forma y sus decimales (ADR 0038), su
 * moneda o su unidad (ADR 0223) y su rótulo, el nombre que la persona le dio para quien mira (ADR
 * 0193).
 */
export interface ColumnSettings {
  readonly name: string;
  readonly label: DatasetColumn["label"];
  readonly format: DatasetColumn["format"];
  readonly decimals: DatasetColumn["decimals"];
  readonly currency: DatasetColumn["currency"];
  readonly unit: DatasetColumn["unit"];
}

/**
 * Los ajustes de las columnas del resultado que los tienen en el dataset publicado. Solo cuando lo
 * que corrió es esa versión publicada: el borrador tiene sus propias columnas.
 */
function columnSettingsOf(
  target: QueryRunTarget,
  resolved: Resolved | undefined,
  columns: readonly { name: string }[],
): ColumnSettings[] {
  if (target.kind !== "dataset" || target.source !== "published") return [];
  const declared = resolved?.dataset?.published?.columns ?? [];
  const present = new Set(columns.map((column) => column.name));
  return declared
    .filter(
      (c) => present.has(c.name) && (c.label !== null || c.format !== null || c.decimals !== null),
    )
    .map((c) => ({
      name: c.name,
      label: c.label,
      format: c.format,
      decimals: c.decimals,
      currency: c.currency,
      unit: c.unit,
    }));
}

/**
 * Todas las columnas que entrega la consulta de un dataset, para escribir sus fórmulas: las que ya
 * recibió quien pide, con el tipo que dijo la fuente, y las que no ve, como las guardó la versión
 * publicada. Estas solo se usan para aplicar la política: ninguna fórmula las puede nombrar.
 */
function pushdownColumnsOf(
  { pushdownColumns = [] }: Pick<QueryRunRequest, "pushdownColumns">,
  { dataset }: Resolved,
  access: AccessDecision | null,
): QueryRunResponse["columns"] {
  const hidden = new Set(access?.hidden ?? []);
  const seen = pushdownColumns.filter(({ name }) => !hidden.has(name));
  const saved = dataset?.published?.columns ?? [];
  return [
    ...seen,
    ...saved.filter(({ name }) => hidden.has(name)).map(({ name, type }) => ({ name, type })),
  ];
}

/** Lo que se suma al tiempo de una consulta para decidir cuánto vive su lugar en la conexión. */
export const SLOT_MARGIN_MS = CLOSE_GRACE_MS + 5000;

/**
 * Suelta el lugar que tomó el motor. Si no se puede, quien pregunta recibe lo mismo que habría
 * recibido, pero el lugar sigue ocupado hasta que venza: el registro del servidor lo dice, para
 * que una cola que se llena sin motivo a la vista tenga por dónde mirarse.
 */
async function releaseOwnSlot(
  logger: Logger,
  slot: Slot,
  where: { workspaceId: string; connectionId: string },
): Promise<void> {
  try {
    await slot.release();
  } catch (error) {
    logger.warn("query.slot.release_failed", { ...where, slotId: slot.id, error });
  }
}

/**
 * Si una ejecución es de segundo plano: nadie espera su respuesta (el precalentado y el refresco de
 * lo vencido, ADR 0111). Es el mismo predicado que decide que corra sin confirmar una lectura
 * grande (`unattended`) y el que usa el reparto de lugares (ADR 0114): lo de segundo plano no cuenta
 * para los topes de la persona y la conexión le da a lo más la mitad de sus lugares.
 */
export function isBackgroundRun(origin: string, cache?: string): boolean {
  return origin === "prewarm" || cache === "refresh";
}

/** Lo que la llave de la caché sabe de la copia que se lee. */
const copyStampOf = (copy: SavedCopy) => () => Promise.resolve(copy.id);

/** La llave de la huella, derivada del secreto de la instalación. */
export function fingerprintKey(authSecret: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(`mixto/query-run/v1:${authSecret}`).digest());
}

/**
 * La huella de una ejecución: igual para los mismos valores, el mismo contexto y el mismo
 * acceso; imposible de adivinar sin la llave.
 *
 * `access` es la decisión de acceso de quien pide, o `null` si la consulta corre sin política.
 * Entra por su forma estable (`accessKey` de `@mixto/core`), que es por alcance y no por
 * persona: dos personas que recibirían lo mismo dan la misma huella, y dos con distinto acceso
 * nunca. Sin política, la huella es la de antes de este contrato.
 *
 * Para la caché (tarea 10): su llave es esta huella más el dataset y su versión. No arma otra
 * por su cuenta, y guarda solo lo que devuelve `executeQuery` con esta misma decisión, que ya
 * viene filtrado. Así dos personas con distinto acceso nunca comparten un resultado.
 */
export function queryFingerprint(
  key: Uint8Array,
  prepared: Pick<PreparedQuery, "normalized" | "context">,
  access: AccessDecision | null,
): string {
  const stable = JSON.stringify({
    params: prepared.normalized,
    context: prepared.context,
    ...(access === null ? {} : { access: accessKey(access) }),
  });
  return createHmac("sha256", key).update(stable, "utf8").digest("hex");
}

/**
 * La huella de una ejecución más lo que la fuente hace sobre su resultado (ADR 0226). El SQL de una
 * fórmula depende además del tipo de sus columnas.
 */
function pushdownFingerprint(
  key: Uint8Array,
  hash: string,
  pushdown: PushdownQuery,
  columns: QueryRunRequest["pushdownColumns"],
): string {
  const typed = pushdown.formulas === undefined ? "" : `:${JSON.stringify(columns ?? [])}`;
  return createHmac("sha256", key)
    .update(`pushdown/v1:${hash}:${JSON.stringify(pushdown)}${typed}`, "utf8")
    .digest("hex");
}

/**
 * La huella de una decisión de acceso, sola: lo que se guarda con un resultado para entregarlo
 * después solo si la decisión de ese momento es la misma. Firmada con la llave del servidor: no
 * deja leer los valores de nadie. `null` sin política.
 */
function decisionKey(key: Uint8Array, access: AccessDecision | null): string | null {
  if (access === null) return null;
  const stable = JSON.stringify({ access: accessKey(access) });
  return createHmac("sha256", key).update(`access/v1:${stable}`, "utf8").digest("hex");
}

/** Lo que corre, ya resuelto (es lo mismo que guarda una consulta larga). */
type Resolved = StoredTarget;

async function resolve(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  target: QueryRunTarget,
): Promise<Resolved> {
  // Lo que la cola guardó al pedirse se corre tal cual: la decisión de acceso se toma de nuevo
  // con quien pidió, igual que para lo demás (`decideRunAccess`).
  if (target.kind === "stored") return target.stored;
  if (target.kind === "model") {
    const { place } = target;
    if (place.kind !== "connection") throw new AppError("internal", "It does not run on a source");
    return { connectionId: place.connectionId, text: "", parameters: [], dataset: null };
  }
  if (target.kind === "dataset") {
    const found = await resolveDataset(deps, actor, {
      workspaceId,
      datasetId: target.datasetId,
      source: target.source,
    });
    return {
      connectionId: found.connectionId,
      text: found.query,
      // El motor y la consulta larga guardan el parámetro como lo lee el motor: sin la columna
      // del rango, que es de la definición (ADR 0176) y no cambia lo que se ejecuta.
      parameters: found.definition.parameters.map(queryParameterOf),
      dataset: {
        id: found.datasetId,
        version: found.number,
        source: found.source,
        published:
          found.source === "published" && found.versionId !== null
            ? { versionId: found.versionId, columns: found.definition.columns }
            : null,
        ...(found.connectionId === null ? { references: found.definition.references } : {}),
      },
    };
  }
  const problems = checkQueryParameters(target.parameters);
  if (problems.length > 0) {
    throw new AppError("validation_failed", "The parameters are not valid", {
      details: { reason: "invalid_declarations", problems },
    });
  }
  return {
    connectionId: target.connectionId,
    text: target.text,
    parameters: target.parameters,
    dataset: null,
  };
}

/** Las columnas de la conexión que bajan los límites. */
interface ConnectionLimitsRow {
  queryMaxRows: number | null;
  queryTimeoutSeconds: number | null;
  queryMaxResultMb: number | null;
  queryMaxReadGb: number | null;
}

/** Lo que una conexión baja de los límites de la instalación. Nunca los sube. */
export function connectionLimits(row: ConnectionLimitsRow, background: boolean): LowerLimits {
  const lower = (value: number | null, unit: number) => (value === null ? undefined : value * unit);
  return {
    maxRows: row.queryMaxRows ?? undefined,
    // El tiempo de la conexión es el de las consultas que esperan respuesta.
    timeoutMs: background ? undefined : lower(row.queryTimeoutSeconds, 1000),
    maxResultBytes: lower(row.queryMaxResultMb, 1024 * 1024),
    maxBytesRead: lower(row.queryMaxReadGb, 1024 * 1024 * 1024),
  };
}

/**
 * Los límites de una ejecución o de una estimación: el techo de la instalación, bajado por la
 * conexión y por lo que pida la petición.
 *
 * Con un filtro de filas de por medio (o si a la persona no le llega ninguna fila: `rowsHeldBack`),
 * lo que la petición baje del tope de bytes leídos no vale.
 * Ese tope se compara con lo que la fuente estima o lee antes del filtro: quien lo baja a su
 * gusto pregunta "¿pasa de tanto?" tantas veces como quiera, y así recupera cuánto hay de lo que
 * no ve (ADR 0090, revisión). Los demás límites sí los baja: cuentan lo que la persona recibe.
 * Lo pedido se valida igual.
 */
function runLimits(
  deps: Pick<QueryRunDeps, "limits">,
  row: ConnectionLimitsRow,
  background: boolean,
  asked: LowerLimits | undefined,
  access: AccessDecision | null,
): QueryLimits {
  const connection = connectionLimits(row, background);
  const limits = narrowLimits(deps.limits, connection, asked);
  if (!rowsHeldBack(access)) return limits;
  return { ...limits, maxBytesRead: narrowLimits(deps.limits, connection).maxBytesRead };
}

/** Los límites de varias conexiones juntas: de cada uno, el más bajo. */
function lowestLimits(rows: readonly ConnectionLimitsRow[]): ConnectionLimitsRow {
  const lowest = (name: keyof ConnectionLimitsRow): number | null =>
    rows.reduce<number | null>((found, { [name]: value }) => {
      if (value === null) return found;
      return found === null ? value : Math.min(found, value);
    }, null);
  return {
    queryMaxRows: lowest("queryMaxRows"),
    queryTimeoutSeconds: lowest("queryTimeoutSeconds"),
    queryMaxResultMb: lowest("queryMaxResultMb"),
    queryMaxReadGb: lowest("queryMaxReadGb"),
  };
}

/** El umbral de aviso de una conexión, en bytes; `null` si no pide confirmar (ADR 0090). */
function confirmReadBytesOf(row: { queryConfirmReadMb: number | null }): number | null {
  return row.queryConfirmReadMb === null ? null : row.queryConfirmReadMb * 1024 * 1024;
}

/**
 * ¿Es el rechazo por falta de confirmación de la lectura (ADR 0090)? No es una falla ni una
 * ejecución: nada salió hacia la fuente más que la estimación.
 */
export function isReadConfirmationRequired(error: unknown): boolean {
  return isAppError(error) && error.details.reason === "read_confirmation_required";
}

/** De dónde salen las filas de una conexión: de su fuente, o del almacén de materialización. */
type QuerySource =
  | { kind: "connector"; connector: AnyConnector; dialect: SqlDialect }
  | {
      kind: "store";
      store: MaterializationStore;
      dialect: SqlDialect;
      /**
       * Con qué se lee el almacén: el lugar de la conexión, el de los datasets del espacio, o las
       * copias que lee un dataset encadenado.
       */
      owner: SessionOwner;
    };

/**
 * La fuente de una conexión del espacio, sin abrirla, y lo que la conexión baja de los límites.
 * Una conexión de la familia SQL ejecuta la consulta en su fuente. Las demás (archivos, API)
 * copiaron sus filas al almacén de materialización, y la consulta corre ahí, con el mismo motor,
 * los mismos límites y la misma decisión de acceso.
 */
/**
 * Lo que se sabe de la fuente de un dataset que lee de otros antes de saber qué copias: es el
 * almacén, sin límites de conexión. Con qué se abre lo dice `chainReading`.
 */
function chainSourceOf(deps: QueryRunDeps, workspaceId: string) {
  const { store } = deps;
  if (store === undefined) {
    throw new AppError("validation_failed", "This installation has no store", {
      details: { reason: "not_a_query_source" },
    });
  }
  const querySource: QuerySource = {
    kind: "store",
    store,
    dialect: store.dialect,
    owner: savedPlaceOf(workspaceId),
  };
  const row = {
    queryMaxRows: null,
    queryTimeoutSeconds: null,
    queryMaxResultMb: null,
    queryMaxReadGb: null,
    queryMaxConcurrent: null,
    queryConfirmReadMb: null,
    // Cerrado mientras no se diga otra cosa: lo que vale sale de las conexiones de origen.
    agentOutput: "structure" as const,
    agentMinRows: AGENT_SUMMARY_INITIAL.minRows,
    agentExtremes: AGENT_SUMMARY_INITIAL.extremes,
  };
  return { querySource, dialect: store.dialect, row };
}

async function sourceOf(deps: QueryRunDeps, workspaceId: string, connectionId: string | null) {
  if (connectionId === null) return chainSourceOf(deps, workspaceId);
  if (!isUuid(connectionId)) throw new AppError("not_found", "Connection not found");
  const [row] = await deps.db
    .select({
      connectorId: connection.connectorId,
      queryMaxRows: connection.queryMaxRows,
      queryTimeoutSeconds: connection.queryTimeoutSeconds,
      queryMaxResultMb: connection.queryMaxResultMb,
      queryMaxReadGb: connection.queryMaxReadGb,
      queryMaxConcurrent: connection.queryMaxConcurrent,
      queryConfirmReadMb: connection.queryConfirmReadMb,
      agentOutput: connection.agentOutput,
      agentMinRows: connection.agentMinRows,
      agentExtremes: connection.agentExtremes,
    })
    .from(connection)
    .where(
      and(
        eq(connection.id, connectionId),
        eq(connection.workspaceId, workspaceId),
        // Una conexión que se está quitando (ADR 0056) ya no se consulta.
        isNull(connection.deletingAt),
      ),
    );
  if (!row) throw new AppError("not_found", "Connection not found");
  const connector = deps.registry.get(row.connectorId);
  if (!connector) {
    throw new AppError("validation_failed", "The connector of this connection is not installed", {
      details: { reason: "unknown_connector" },
    });
  }
  const { manifest } = connector;
  let querySource: QuerySource;
  if (manifest.family === "sql") {
    querySource = { kind: "connector", connector, dialect: manifest.dialect };
  } else if (deps.store !== undefined) {
    // Toda fuente que no ejecuta consultas (archivos, una API, lo que venga) copió sus filas al
    // almacén: la consulta corre ahí, sin que el motor sepa de qué familia es.
    querySource = {
      kind: "store",
      store: deps.store,
      dialect: deps.store.dialect,
      owner: { workspaceId, connectionId },
    };
  } else {
    throw new AppError("validation_failed", "This connection does not run queries", {
      details: { reason: "not_a_query_source" },
    });
  }
  return { querySource, dialect: querySource.dialect, row };
}

/**
 * Abre la fuente de una consulta. Abrir cuenta en su tiempo: un conector que no responde al abrir
 * no retiene el pedido, y si abre tarde se cierra sin esperar. Quien llama cierra la sesión.
 */
async function openSource(
  deps: QueryRunDeps,
  source: QuerySource,
  target: { workspaceId: string; connectionId: string | null },
  time: { timeoutMs: number; signal: AbortSignal | undefined; elapsedMs?: number },
): Promise<{ session: ConnectorSession; capabilities: readonly Capability[] }> {
  if (source.kind === "connector") {
    const { connectionId } = target;
    if (connectionId === null) throw new AppError("internal", "A connector needs a connection");
    const opened = await withinTime(
      time.timeoutMs,
      time.signal,
      (signal) =>
        openConnectionSession(
          { ...deps, log: deps.logger },
          { workspaceId: target.workspaceId, connectionId, signal },
        ),
      (late) => {
        void closeWithin(late.session, CLOSE_GRACE_MS);
      },
      time.elapsedMs,
    );
    return { session: opened.session, capabilities: opened.connector.manifest.capabilities };
  }
  return openStore(source.store, source.owner, time);
}

/**
 * El almacén abre una sesión que solo lee las tablas de ese lugar (o las copias que se le nombran,
 * ADR 0275), con su propia credencial de base (ADR 0033 y 0064): ni con una consulta armada a propósito llega a otra cosa, tampoco a las
 * tablas de otra conexión de archivos del espacio.
 */
async function openStore(
  store: MaterializationStore,
  owner: SessionOwner,
  time: { timeoutMs: number; signal: AbortSignal | undefined; elapsedMs?: number },
): Promise<{ session: ConnectorSession; capabilities: readonly Capability[] }> {
  const session = await withinTime(
    time.timeoutMs,
    time.signal,
    (signal) => store.openSession(owner, { signal }),
    (late) => {
      void closeWithin(late, CLOSE_GRACE_MS);
    },
    time.elapsedMs,
  );
  return { session, capabilities: store.capabilities };
}

/** Cómo termina una ejecución, para el historial. */
interface Outcome {
  result?: QueryResult;
  /** El resultado se guardó en el almacén, sin entregárselo a nadie: solo sus cuentas (ADR 0269). */
  copied?: StreamStats;
  /** El resultado salió de la caché (o lo dejó otra petición que lo calculaba), no de la fuente. */
  cached?: { ageSeconds: number; expiresAt: Date | null };
  /** Lo que salió de la caché estaba vencido (ADR 0111) y qué pasó con su refresco. */
  stale?: { refresh: RefreshState };
  error?: unknown;
  hash: string | null;
  /** Lo estimado llegó al umbral de aviso y la consulta siguió: confirmada o sin quién confirme. */
  readPassed?: ReadConfirmationPassed & { thresholdBytes: number };
}

/**
 * El error como se guarda: el de la fuente, o el código y el motivo de la app.
 *
 * `governed` dice que hay una política de acceso de por medio. Entonces el mensaje original de
 * la fuente no se guarda: puede repetir un valor de una fila o de una columna que no todos
 * reciben, y el historial y el registro los lee después otra gente. Queda la clase del error y
 * el mensaje fijo del conector, que no trae nombres ni valores de la fuente.
 */
function storedError(error: unknown, governed: boolean) {
  const whole = toSourceErrorData(error);
  const source =
    whole !== null && governed ? { errorClass: whole.errorClass, message: whole.message } : whole;
  if (!isAppError(error)) return { code: "internal", error: null, source };
  const reason = typeof error.details.reason === "string" ? error.details.reason : undefined;
  const limit = typeof error.details.limit === "string" ? error.details.limit : undefined;
  // De una política que no calza con el resultado se guarda qué columnas faltan: son nombres
  // de la configuración, no datos.
  const policy =
    reason === "access_policy_not_applicable"
      ? { problem: error.details.problem, columns: error.details.columns }
      : {};
  const app = reason === undefined && limit === undefined ? null : { reason, limit, ...policy };
  return { code: error.code, error: source ?? app, source };
}

/** Un error sin su mensaje: su nombre y por dónde pasó. */
function withoutMessage(error: unknown): { name: string; trace: string[] } {
  if (!(error instanceof Error)) return { name: typeof error, trace: [] };
  const trace = (error.stack ?? "").split("\n").filter((line) => /^\s+at\s/.test(line));
  return { name: error.name, trace: trace.map((line) => line.trim()) };
}

async function record(
  deps: QueryRunDeps,
  run: {
    id: string;
    actor: Actor;
    workspaceId: string;
    origin: QueryRunOrigin;
    resolved: Resolved | null;
    connectionId: string | null;
    durationMs: number;
    /** Hay una política de acceso de por medio: no se guarda el mensaje de la fuente. */
    governed: boolean;
  },
  outcome: Outcome,
): Promise<void> {
  const { result, copied, error } = outcome;
  const cancelled = isAppError(error) && error.details.reason === "cancelled";
  const done = result !== undefined || copied !== undefined;
  const status = done ? "succeeded" : cancelled ? "cancelled" : "failed";
  const failure = done || cancelled ? null : storedError(error, run.governed);
  const row = {
    id: run.id,
    workspaceId: run.workspaceId,
    userId: run.actor.userId,
    origin: run.origin,
    connectionId: run.connectionId,
    datasetId: run.resolved?.dataset?.id ?? null,
    datasetVersion: run.resolved?.dataset?.version ?? null,
    paramsHash: outcome.hash,
    status,
    fromCache: outcome.cached !== undefined,
    durationMs: run.durationMs,
    rowCount: result?.stats.rows ?? copied?.rows ?? null,
    truncatedBy: result?.truncatedBy ?? null,
    resultBytes: result?.stats.resultBytes ?? null,
    // De la caché no se leyó nada de la fuente.
    bytesRead: outcome.cached ? null : (result?.stats.bytesRead ?? copied?.bytesRead ?? null),
    errorCode: failure?.code ?? null,
    errorClass: failure?.source?.errorClass ?? null,
    error: failure?.error ?? null,
    // Sobre el umbral de aviso y sin confirmación: solo pasa cuando no hay quién confirme.
    readUnconfirmed: outcome.readPassed?.outcome === "unattended",
  } as const;
  const line = {
    runId: run.id,
    workspaceId: run.workspaceId,
    connectionId: run.connectionId,
    datasetId: row.datasetId,
    origin: run.origin,
    status,
    durationMs: run.durationMs,
    rows: row.rowCount,
    truncatedBy: row.truncatedBy,
    bytesRead: row.bytesRead,
    fromCache: row.fromCache,
    ...(row.readUnconfirmed ? { readUnconfirmed: true } : {}),
  };
  if (failure) {
    deps.logger.warn("query.run.failed", {
      ...line,
      errorCode: failure.code,
      ...(failure.source ? { sourceError: failure.source } : { detail: failure.error }),
      // Un error que no es de la app es una falla interna. Con una política de por medio se
      // anota qué fue y dónde, sin su mensaje, que podría repetir un valor.
      ...(isAppError(error) ? {} : { error: run.governed ? withoutMessage(error) : error }),
    });
  } else {
    deps.logger.info("query.run", line);
  }
  try {
    await deps.db.insert(queryRun).values(row);
  } catch (insertError) {
    // Que el historial falle no le quita el resultado a quien pidió; queda en el registro.
    deps.logger.error("query.run.record_failed", { runId: run.id, error: insertError });
  }
}

/**
 * Una consulta corrió sobre el umbral de aviso de su conexión sin que nadie la confirmara, porque
 * no había quién (el precalentado, o el refresco de lo vencido): además de la marca en el
 * historial, queda en la auditoría, a nombre de quien encendió el precalentado o de quien recibió
 * lo vencido. Que la auditoría falle no le quita el resultado a nadie; queda en el registro.
 */
async function noteUnconfirmedRead(
  deps: QueryRunDeps,
  run: {
    id: string;
    actor: Actor;
    workspaceId: string;
    origin: QueryRunOrigin;
    resolved: Resolved | null;
    connectionId: string | null;
    /** La página publicada cuya publicación hizo de confirmación (ADR 0183), si fue por ella. */
    pageId: string | null;
  },
  passed: ReadConfirmationPassed & { thresholdBytes: number },
): Promise<void> {
  const datasetId = run.resolved?.dataset?.id ?? null;
  try {
    await recordAudit(deps.db, {
      workspaceId: run.workspaceId,
      actorId: run.actor.userId,
      action: "query_run.read_unconfirmed",
      entityType: datasetId === null ? "connection" : "dataset",
      entityId: datasetId ?? run.connectionId,
      after: {
        runId: run.id,
        origin: run.origin,
        connectionId: run.connectionId,
        confirmReadBytes: passed.thresholdBytes,
        estimatedBytesRead: passed.estimatedBytesRead,
        ...(run.pageId === null ? {} : { pageId: run.pageId }),
      },
    });
  } catch (error) {
    deps.logger.error("query.run.audit_failed", { runId: run.id, error });
  }
}

/**
 * Compara las columnas de la versión publicada que acaba de correr con las que guardó, y deja el
 * aviso de cambio de esquema al día. Que falle no le quita el resultado a quien pidió.
 *
 * Una columna oculta (ADR 0032) no le llega a nadie que lea el dataset, así que el resultado no
 * la trae aunque la fuente la siga entregando: no se compara. Sin esto, cada ejecución de un
 * dataset con una columna oculta dejaba el aviso de que la fuente la había quitado. Si de verdad
 * desaparece de la fuente, la política deja de calzar y la ejecución falla antes de llegar aquí.
 * Se le pasan las columnas ocultas aparte, sin quitarlas de lo que guardó la versión: si se
 * ocultan todas, lo que llegue igual es nuevo.
 */
async function noteResultSchema(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  resolved: Resolved | null,
  access: AccessDecision | null,
  result: Pick<QueryResult, "columns">,
): Promise<void> {
  const dataset = resolved?.dataset;
  const published = dataset?.published;
  if (!dataset || !published || dataset.version === null) return;
  try {
    await observeResultSchema(deps, actor, {
      workspaceId,
      datasetId: dataset.id,
      // La versión entera: qué se oculta lo decide `observeResultSchema`, y una línea base que
      // queda vacía por ocultar no es una versión sin columnas guardadas.
      version: { id: published.versionId, number: dataset.version, columns: published.columns },
      hidden: access?.hidden ?? [],
      measured: result.columns.map((column) => ({ name: column.name, type: column.type })),
    });
  } catch (error) {
    deps.logger.error("dataset.schema_check_failed", { datasetId: dataset.id, error });
  }
}

/**
 * El error para quien pidió: el mismo, con el número de la ejecución. Un error de la fuente
 * lleva además el mensaje original si quien pide puede verlo (`canSeeSource`). Las columnas que
 * nombra una política que no calza con el resultado van solo a esa misma persona: a las demás
 * les llega el motivo, sin nombres.
 *
 * Con una política de por medio (`governed`) el error que sale no lleva el original adentro:
 * quien lo reciba y lo anote (la ruta anota entero lo que no es un error de la app, y una
 * superficie nueva puede anotar la causa) no puede escribir sin querer un valor que el mensaje
 * de la fuente o el de una falla interna repitan. Una falla interna sale como un error interno
 * sin texto propio, con el número de la ejecución, que la une con su línea del registro.
 *
 * Si la fuente no entendió la consulta y alguno de sus parámetros viajó con su tipo escrito en la
 * marca (`typed`), el error lo dice (`typedParameters`), con el nombre de cada parámetro y el
 * tipo con que viajó, nunca su valor: una consulta que comparaba un número con una columna de
 * texto, o que lo usaba donde la fuente pide un entero, deja de correr, y la persona tiene que
 * saber qué declarar. Va a quien puede ver el mensaje de la fuente, que es quien edita la consulta.
 */
function answerError(
  error: unknown,
  runId: string | null,
  canSeeSource: boolean,
  governed: boolean,
  typed: readonly TypedParameter[] = [],
): unknown {
  if (!isAppError(error) || error.status >= 500) {
    return governed
      ? new AppError("internal", "The query failed", {
          details: runId === null ? {} : { runId },
        })
      : error;
  }
  const source = canSeeSource && sourceErrorClass(error) !== null ? toSourceErrorData(error) : null;
  let details = error.details;
  if (details.reason === "access_policy_not_applicable" && !canSeeSource) {
    const { columns: _names, ...unnamed } = details;
    details = unnamed;
  }
  // La consulta sobre el almacén nombra una tabla que su conexión no tiene: cada conexión de
  // archivos tiene sus propias tablas (ADR 0064), y un dataset que juntaba tablas de dos dejó de
  // poder correr. El motivo no nombra la tabla: lo sabe quien puede ver el mensaje de la fuente.
  const missingTable = isStoreMissingTable(error);
  if (missingTable) details = { ...details, reason: "table_not_in_connection" };
  // El aviso de tipos va cuando la fuente no entendió la consulta y no se sabe por qué. Con una
  // tabla que falta ya se sabe: no son los tipos.
  const withTypes = source?.errorClass === "syntax" && typed.length > 0 && !missingTable;
  return new AppError(error.code, error.message, {
    details: {
      ...details,
      ...(runId === null ? {} : { runId }),
      ...(source ? { sourceError: source } : {}),
      ...(withTypes ? { typedParameters: typed } : {}),
    },
    ...(governed ? {} : { cause: error }),
  });
}

/** Lo que se sabe de una ejecución aunque falle a mitad de los pasos 1 a 4, para el historial. */
interface Progress {
  resolved?: Resolved;
  /** La conexión, una vez que se sabe que es del espacio. `null`: lee de copias. */
  connectionId?: string | null;
  /** La decisión de acceso, una vez tomada. `null`: la consulta corre sin política. */
  access?: AccessDecision | null;
  /**
   * Si hay una política de por medio: la del dataset que corre o, en el SQL libre, alguna de su
   * conexión. Se sabe antes de tocar la fuente, así que ningún error que venga de ella se
   * guarda sin haberlo decidido.
   */
  governed?: boolean;
  /**
   * Los parámetros que viajan a la fuente con el tipo que se declaró escrito en la marca (ADR
   * 0066). Si la fuente rechaza la consulta, se le dicen a quien la escribe.
   */
  typed?: readonly TypedParameter[];
}

/** Lo que dejan los pasos 1 a 4. */
export interface Prepared {
  resolved: Resolved;
  row: ConnectionLimitsRow & {
    queryMaxConcurrent: number | null;
    /** Desde cuántos megabytes estimados el editor pide confirmar (ADR 0090). */
    queryConfirmReadMb: number | null;
    /** Qué recibe un agente de esta conexión. `null`: lo que fija la instalación (ADR 0271). */
    agentOutput: AgentOutputLevel | null;
    /** Qué cuenta como cifra resumida, cuando solo recibe esas. */
    agentMinRows: number;
    agentExtremes: AgentExtremes;
  };
  querySource: QuerySource;
  prepared: PreparedQuery;
  /** La decisión de acceso de quien pide. `null`: la consulta corre sin política. */
  access: AccessDecision | null;
  governed: boolean;
  /** Con qué decisión corre, para quien guarda el resultado. */
  stamp: AccessStamp;
  /** La huella de los valores, del contexto y del acceso. */
  hash: string;
  /** La copia guardada que se lee en vez de la fuente. `null`: se consulta en vivo. */
  copy: SavedCopy | null;
  /** Las copias que lee un dataset encadenado que se corre ahora; vacío en los demás. */
  sources: readonly ChainSource[];
  /** La huella de esas copias tal como se eligieron (`ChainReading.stamp`); `null` en los demás. */
  sourcesStamp: string | null;
}

/**
 * El acceso a datos (ADR 0032), dentro del paso 3. Decide por lo ya resuelto, venga de una
 * petición o de lo que guardó la cola, así vale igual para los dos caminos:
 *
 * - La versión publicada de un dataset corre con su política, para quien sea que pida.
 * - Todo lo demás es SQL libre (una consulta suelta, un borrador): el motor no puede filtrar un
 *   texto que no conoce, así que no lo corre para quien no ve todo lo que hay en la conexión.
 */
async function decideRunAccess(
  deps: QueryRunDeps,
  current: Actor,
  workspaceId: string,
  resolved: Resolved,
  statement: { governed: boolean; connectionId: string } | null,
  reader: DataReader,
): Promise<{ access: AccessDecision | null; governed: boolean; stamp: AccessStamp }> {
  if (statement !== null) {
    // El acceso ya va dentro de la sentencia: aquí no se vuelve a aplicar.
    return {
      access: null,
      governed: statement.governed,
      stamp: { kind: "connection", connectionId: statement.connectionId },
    };
  }
  const target = resolved.dataset;
  // Un dataset que lee de otros exige ver enteros todos sus orígenes, al leer y no solo al
  // refrescar (ADR 0275). Sobre su resultado se aplica además su propia política, si es lo
  // publicado; su borrador no es SQL libre sobre una conexión: solo llega a lo que se ve entero.
  const chain =
    resolved.connectionId === null
      ? await assertSeesSources(deps.db, current, workspaceId, target?.references ?? [], reader)
      : null;
  if (target !== null && target.source === "published") {
    const access = await datasetAccessDecision(
      deps.db,
      current,
      { workspaceId, datasetId: target.id },
      reader,
    );
    // La política se va con el dataset. Lo que guardó la cola no lo vuelve a buscar: si lo
    // borraron, la decisión saldría vacía y la consulta correría sin filtro. Se mira después de
    // decidir: si el dataset sigue, la decisión se tomó con su política.
    const [still] = await deps.db
      .select({ id: dataset.id })
      .from(dataset)
      .where(and(eq(dataset.id, target.id), eq(dataset.workspaceId, workspaceId)));
    if (!still) throw new AppError("not_found", "Dataset not found");
    return {
      access,
      governed: access !== null || chain?.governed === true,
      stamp: {
        kind: "dataset",
        datasetId: target.id,
        key: decisionKey(deps.fingerprintKey, access),
      },
    };
  }
  const { connectionId } = resolved;
  if (connectionId === null) {
    if (target === null) throw new AppError("internal", "A query needs a connection");
    return {
      access: null,
      governed: chain?.governed === true,
      stamp: { kind: "dataset", datasetId: target.id, key: null },
    };
  }
  const found = await assertFullConnectionAccess(
    deps.db,
    current,
    { workspaceId, connectionId },
    reader,
  );
  return {
    access: null,
    governed: found.governed,
    stamp: { kind: "connection", connectionId },
  };
}

/** Quién va a leer lo que se ejecuta. */
const readerOf = (origin: QueryRunOrigin): DataReader => (origin === "agent" ? "agent" : "person");

/** Lo que una conexión eligió para los agentes, con el nivel de la instalación si no eligió. */
export const agentPolicyOf = (
  deps: Pick<QueryRunDeps, "agentOutput">,
  row: Pick<Prepared["row"], "agentOutput" | "agentMinRows" | "agentExtremes">,
): AgentOutputPolicy => ({
  level: row.agentOutput ?? deps.agentOutput ?? "structure",
  minRows: row.agentMinRows,
  extremes: row.agentExtremes,
});

/**
 * El nivel de salida hacia agentes (ADR 0271). Se mira en la conexión que esta misma ejecución
 * resolvió, no en una leída antes: mover el dataset a otra conexión entre medio no lo esquiva. El
 * refresco de lo vencido no le entrega nada a nadie.
 */
function assertAgentOutput(
  deps: Pick<QueryRunDeps, "agentOutput">,
  row: Parameters<typeof agentPolicyOf>[1],
  request: Pick<QueryRunRequest, "origin" | "agentAnswer" | "cache">,
): void {
  if (request.origin !== "agent" || request.cache === "refresh") return;
  const policy = agentPolicyOf(deps, row);
  const answer = request.agentAnswer ?? { kind: "rows" };
  if (agentOutputCovers(policy, answer)) return;
  // Con cifras prometidas y un nivel que las da, lo que no alcanza es la regla: la cambiaron
  // después de que quien llama la leyó.
  const changed = policy.level === "aggregates" && answer.kind === "aggregates";
  throw new AppError("forbidden", "This connection does not give agents that kind of data", {
    details: {
      reason: changed ? "agent_output_changed" : "agent_output_restricted",
      level: policy.level,
      answer: answer.kind,
    },
  });
}

/** Una sentencia ya armada, con la forma de una consulta preparada: sin variables ni parámetros. */
function statementAsPrepared(statement: CompiledQuery, dialect: SqlDialect): PreparedQuery {
  return {
    template: parseTemplate("", dialect),
    values: new Map(),
    sql: statement.sql,
    params: statement.params,
    normalized: [statement.sql, statement.params.map(String)],
    context: {},
    skeleton: statement.sql,
    applied: new Set(),
  };
}

/**
 * Los pasos 1 a 4: resolver, validar parámetros, el filtro de solo lectura, el acceso a datos y
 * la huella. No ejecuta ni anota nada. Lo usa la ejecución (también la de la cola), y quien
 * pide una consulta larga para que sus errores salgan al pedirla y no cuando le toque a la cola.
 */
async function prepareRun(
  deps: QueryRunDeps,
  current: Actor,
  workspaceId: string,
  request: Pick<QueryRunRequest, "target" | "params" | "requireParameters"> & {
    origin: QueryRunOrigin;
  },
  progress: Progress = {},
  saved: SavedChoice = ANY_COPY,
): Promise<Prepared> {
  const resolved = await resolve(deps, current, workspaceId, request.target);
  progress.resolved = resolved;
  const source = await sourceOf(deps, workspaceId, resolved.connectionId);
  const { querySource, dialect } = source;
  // Un dataset que lee de otros da a un agente lo que den todas las conexiones de las que viene.
  const chained =
    resolved.connectionId === null && request.origin === "agent"
      ? await chainAgentPolicy(
          deps.db,
          workspaceId,
          resolved.dataset?.references ?? [],
          deps.agentOutput ?? "structure",
        )
      : null;
  const row =
    chained === null
      ? source.row
      : {
          ...source.row,
          agentOutput: chained.level,
          agentMinRows: chained.minRows,
          agentExtremes: chained.extremes,
        };
  progress.connectionId = resolved.connectionId;
  const { access, governed, stamp } = await decideRunAccess(
    deps,
    current,
    workspaceId,
    resolved,
    request.target.kind === "model" && resolved.connectionId !== null
      ? { governed: request.target.governed, connectionId: resolved.connectionId }
      : null,
    readerOf(request.origin),
  );
  progress.access = access;
  progress.governed = governed;
  const literal = querySource.kind === "connector" ? querySource.connector.literal : undefined;
  const { target } = request;
  let prepared =
    target.kind === "model"
      ? statementAsPrepared(target.statement, dialect)
      : prepareQuery({
          text: resolved.text,
          declarations: resolved.parameters,
          input: request.params,
          context: await queryContextOf(deps, current, workspaceId),
          dialect,
          literal: literal === undefined ? undefined : (param) => literal(param),
        });
  const missing = (request.requireParameters ?? []).filter((name) => !prepared.applied.has(name));
  if (missing.length > 0) {
    // Antes de la llave de caché: lo guardado de esta consulta tampoco aplicó ese valor.
    throw new AppError("validation_failed", "A parameter does not reach the query", {
      details: { reason: "parameter_not_applied", parameters: missing },
    });
  }
  assertReadOnly(prepared.skeleton, dialect);
  // La copia guardada, si el dataset tiene una que valga para esta versión (ADR 0269). Va después
  // de revisar la consulta del dataset y de decidir el acceso: lo que se rechaza en vivo se rechaza
  // igual, y la decisión se aplica igual sobre las filas de la copia.
  const chosen =
    saved.mode === "live"
      ? null
      : await savedCopyOf(deps, current, workspaceId, resolved, prepared, saved.avoid);
  if (chosen !== null) {
    const { store, copy } = chosen;
    const reading = statementAsPrepared(
      copyStatement(copy, (name) => quoteIdentifier(store.dialect, name)),
      store.dialect,
    );
    return {
      resolved,
      row,
      querySource: {
        kind: "store",
        store,
        dialect: store.dialect,
        owner: savedPlaceOf(workspaceId),
      },
      prepared: reading,
      access,
      governed,
      stamp,
      hash: queryFingerprint(deps.fingerprintKey, reading, access),
      copy,
      sources: [],
      sourcesStamp: null,
    };
  }
  let sources: readonly ChainSource[] = [];
  let sourcesStamp: string | null = null;
  let from: QuerySource = querySource;
  if (resolved.connectionId === null && querySource.kind === "store") {
    // Se lee de las copias de sus orígenes, con una credencial que solo llega a lo que se deja ver
    // de ellas (ADR 0275). La consulta va envuelta: cada origen es una tabla con su nombre.
    const datasetId = resolved.dataset?.id;
    if (datasetId === undefined) throw new AppError("internal", "A query needs a connection");
    const reading = await chainReading(
      deps,
      deps.db,
      current,
      { workspaceId, datasetId },
      resolved.dataset?.references ?? [],
      saved.avoid,
      readerOf(request.origin),
    );
    sources = reading.sources;
    sourcesStamp = reading.stamp;
    from = { ...querySource, owner: reading.owner };
    prepared = {
      ...prepared,
      sql: chainStatement(withoutSeparator(prepared.sql, dialect), sources, (name) =>
        quoteIdentifier(dialect, name),
      ),
    };
  }
  progress.typed = typedParameters(prepared, resolved.parameters, dialect);
  const hash = queryFingerprint(
    deps.fingerprintKey,
    prepared,
    target.kind === "model" ? target.access : access,
  );
  return {
    resolved,
    row,
    querySource: from,
    prepared,
    access,
    governed,
    stamp,
    hash,
    copy: null,
    sources,
    sourcesStamp,
  };
}

/**
 * De cuándo son los datos, si salen de copias: la copia del dataset o, en uno encadenado que corre
 * ahora, las de sus orígenes (la más vieja, y atrasado si alguna lo está).
 */
function savedNote(
  copy: SavedCopy | null,
  sources: readonly ChainSource[],
  now: Date,
): { readAt: Date; expectedSeconds: number | null; late: boolean } | null {
  if (copy !== null) {
    return { readAt: copy.readAt, expectedSeconds: copy.expectedSeconds, late: isLate(copy, now) };
  }
  const [first, ...rest] = sources.map((source) => source.copy);
  if (first === undefined) return null;
  const oldest = rest.reduce((found, next) => (next.readAt < found.readAt ? next : found), first);
  return {
    readAt: oldest.readAt,
    expectedSeconds: oldest.expectedSeconds,
    late: [first, ...rest].some((each) => isLate(each, now)),
  };
}

/**
 * Las copias de origen que ya no están, si eso explica la falla: un refresco puso otra entre que se
 * eligieron y se leyeron.
 */
async function goneCopies(
  db: Database,
  sources: readonly ChainSource[],
  error: unknown,
): Promise<string[]> {
  if (sources.length === 0) return [];
  const table =
    isAppError(error) && error.details.reason === "saved_copy_gone" ? error.details.table : null;
  if (table !== null) {
    return sources.flatMap(({ copy }) => (copyTableOf(copy.id) === table ? [copy.id] : []));
  }
  if (!isStoreMissingTable(error)) return [];
  const ids = sources.map((source) => source.copy.id);
  const current = await db
    .select({ id: datasetCopy.id })
    .from(datasetCopy)
    .where(and(inArray(datasetCopy.id, ids), isNull(datasetCopy.retiredAt)));
  const still = new Set(current.map((row) => row.id));
  return ids.filter((id) => !still.has(id));
}

/**
 * La copia que se lee en vez de la fuente, o `null` si el dataset se consulta en vivo. Solo la
 * versión publicada tiene copias. Si está en modo guardado, no hay copia que valga y su dueño pidió
 * no ir a la fuente, falla: quien mira tiene que saber que falta refrescar.
 */
async function savedCopyOf(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  resolved: Resolved,
  prepared: PreparedQuery,
  avoid: ReadonlySet<string>,
): Promise<{ store: MaterializationStore; copy: SavedCopy } | null> {
  const target = resolved.dataset;
  if (target === null || target.source !== "published" || target.published === null) return null;
  const state = await savedStateOf(
    deps.db,
    {
      workspaceId,
      datasetId: target.id,
      connectionId: resolved.connectionId,
      versionId: target.published.versionId,
      context: prepared.context,
      connectionStamp: () => {
        const { connectionId } = resolved;
        return connectionId === null
          ? chainStamp(
              deps,
              deps.db,
              actor,
              workspaceId,
              target.references ?? [],
              new Set([target.id]),
            )
          : currentConnectionStamp(deps.db, { workspaceId, connectionId });
      },
    },
    avoid,
  );
  if (state.kind === "live") return null;
  if (state.kind === "copy" && deps.store !== undefined) {
    return { store: deps.store, copy: state.copy };
  }
  if (state.kind === "none" && state.unavailable) {
    throw new AppError("conflict", "The saved copy of this dataset is not up to date", {
      details: { reason: "saved_copy_missing" },
    });
  }
  return null;
}

/**
 * Si la versión publicada de la página, en ese espacio, declara el dataset. Es la misma lectura que
 * «dónde se usa un dataset» (`pageVersion.datasetIds`, `pages.ts`), solo sobre la publicada: un
 * borrador no le da a nadie los datos de un dataset.
 */
/** La versión publicada de la página declara el modelo (ADR 0246). */
export async function pagePublishesModel(
  db: Database,
  workspaceId: string,
  pageId: string,
  modelId: string,
): Promise<boolean> {
  if (!isUuid(pageId) || !isUuid(modelId)) return false;
  const [found] = await db
    .select({ id: page.id })
    .from(page)
    .innerJoin(pageVersion, eq(pageVersion.id, page.publishedVersionId))
    .where(
      and(
        eq(page.id, pageId),
        eq(page.workspaceId, workspaceId),
        isNull(page.deletedAt),
        versionDeclaresModel(modelId),
      ),
    )
    .limit(1);
  return found !== undefined;
}

async function pagePublishesDataset(
  db: Database,
  workspaceId: string,
  pageId: string,
  datasetId: string,
): Promise<boolean> {
  if (!isUuid(pageId) || !isUuid(datasetId)) return false;
  const [found] = await db
    .select({ id: page.id })
    .from(page)
    .innerJoin(pageVersion, eq(pageVersion.id, page.publishedVersionId))
    .where(
      and(
        eq(page.id, pageId),
        eq(page.workspaceId, workspaceId),
        isNull(page.deletedAt),
        sql`${pageVersion.datasetIds} @> array[${datasetId.toLowerCase()}]::uuid[]`,
      ),
    )
    .limit(1);
  return found !== undefined;
}

/**
 * El dataset publicado al que apunta lo que corre, si es eso: un dataset por su versión publicada, o
 * lo que la cola guardó de una (el refresco de lo vencido que pidió quien solo ve, ADR 0183).
 */
function publishedDatasetOf(target: QueryRunTarget): string | undefined {
  if (target.kind === "dataset")
    return target.source === "published" ? target.datasetId : undefined;
  if (target.kind === "stored" && target.stored.dataset?.source === "published") {
    return target.stored.dataset.id;
  }
  return undefined;
}

/**
 * Quién es quien pide hoy y si puede ejecutar. Va antes de todo lo demás (paso 3). Con `query.edit`
 * sobre la consulta, o (ADR 0183) con `page.view` sobre la página publicada que declara el dataset,
 * y solo para su versión publicada.
 *
 * `viaPage` dice que la versión publicada de la página nombrada declara ese dataset y que quien
 * pide la puede ver. Vale también para quien tiene `query.edit`: lo que corre es lo que la página
 * publicó, y la publicación es la confirmación de lectura de quien la publicó (ADR 0183, punto 11).
 * Con una página que no lo declara, `viaPage` es falso y no abre nada.
 */
async function authorize(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  target: QueryRunTarget,
  via?: QueryRunRequest["page"],
): Promise<{ current: Actor; resource: ResourceFor<"query.edit">; viaPage: boolean }> {
  const datasetId =
    target.kind === "dataset"
      ? target.datasetId
      : target.kind === "stored"
        ? target.stored.dataset?.id
        : undefined;
  const resource = {
    type: "query" as const,
    workspaceId,
    ...(datasetId === undefined ? {} : { id: datasetId }),
  };
  const current = await findActor(deps.db, { userId: actor.userId, workspaceId });
  const published = publishedDatasetOf(target);
  const viaPage =
    via !== undefined &&
    current !== null &&
    can(current, "page.view", { type: "page", workspaceId, id: via.pageId }) &&
    (target.kind === "model"
      ? await pagePublishesModel(deps.db, workspaceId, via.pageId, target.modelId)
      : published !== undefined &&
        (await pagePublishesDataset(deps.db, workspaceId, via.pageId, published)));
  if (viaPage && current !== null) return { current, resource, viaPage };
  assertCan(current, "query.edit", resource);
  if (current === null) throw new AppError("forbidden", "Not allowed: query.edit");
  return { current, resource, viaPage: false };
}

/**
 * Pide una consulta larga: revisa lo mismo que una ejecución (permiso, acceso a datos,
 * parámetros, solo lectura) y devuelve lo ya resuelto, para guardarlo y que corra la cola tal
 * cual se revisó. Como por el camino directo, un intento rechazado de SQL libre queda en el
 * historial (ADR 0032).
 */
export async function checkRunRequest(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: Pick<QueryRunRequest, "target" | "params" | "origin" | "page">,
): Promise<{ stored: StoredTarget & { connectionId: string } }> {
  if (request.target.kind === "model") {
    // Lo del modelo se responde al momento: su sentencia ya lleva el acceso de quien pide y no
    // se guarda para correr después.
    throw new AppError("internal", "A model statement cannot be queued");
  }
  const started = performance.now();
  const { current } = await authorize(deps, actor, workspaceId, request.target, request.page);
  const progress: Progress = {};
  try {
    const { resolved } = await prepareRun(deps, current, workspaceId, request, progress);
    if (resolved.connectionId === null) {
      // Lee de copias con la credencial de este momento: no se guarda para correr después.
      throw new AppError("validation_failed", "This dataset cannot run as a long query", {
        details: { reason: "chain_long_query" },
      });
    }
    return { stored: { ...resolved, connectionId: resolved.connectionId } };
  } catch (error) {
    if (isAppError(error) && error.details.reason === "data_access_restricted") {
      await record(
        deps,
        {
          id: uuidv7(),
          actor: current,
          workspaceId,
          origin: request.origin,
          resolved: progress.resolved ?? null,
          connectionId: progress.connectionId ?? null,
          durationMs: Math.max(0, Math.round(performance.now() - started)),
          governed: progress.governed ?? false,
        },
        { error, hash: null },
      );
    }
    throw error;
  }
}

/** Corre una consulta con los permisos de quien pide y deja su rastro en el historial. */
export async function runQuery(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryRunRequest,
): Promise<QueryRunResponse> {
  const started = performance.now();
  const { target } = request;
  if (target.kind === "model" && target.place.kind === "copies") {
    return runOnCopies(deps, actor, workspaceId, request, target, target.place.copies, started);
  }
  // Las copias guardadas que se buscaron y ya no estaban (ADR 0269). Cada vuelta suma una y no la
  // vuelve a elegir: termina con la copia de ahora o, si no hay otra, como un dataset sin copia.
  const gone = new Set<string>();
  for (;;) {
    try {
      return await runOnce(deps, actor, workspaceId, request, {
        // La que ya lanzó su trabajo en la fuente recoge ese trabajo.
        mode: request.driver !== undefined && request.cache === "off" ? "live" : "copy",
        avoid: gone,
        started,
      });
    } catch (error) {
      if (!(error instanceof SavedCopyGone)) throw error;
      for (const copyId of error.copyIds) gone.add(copyId);
      deps.logger.info("query.run.saved_copy_gone", { workspaceId, copyIds: error.copyIds });
    }
  }
}

type ExecuteOptions = Parameters<typeof executeQuery>[0];

/** Lo que corre el motor en una sesión ya abierta, y con qué acceso. */
interface Execution {
  query: ExecuteOptions["query"];
  access: AccessDecision | null;
  /**
   * Quién aplica la política: el motor, fila por fila, o la misma sentencia, que ya la lleva
   * dentro (lo agrupado y lo del modelo). La decisión va siempre: el motor la necesita para saber
   * qué puede contar de lo que leyó.
   */
  policy: "engine" | "statement";
}

/**
 * El único lugar donde el motor ejecuta (ADR 0032, "una sola puerta"), vaya a la fuente, a una
 * copia guardada o a las copias de un modelo.
 */
function execute(
  source: DrivenSession & { elapsedMs?: number },
  { query, access, policy }: Execution,
  options: Pick<ExecuteOptions, "prefilter" | "readConfirmation" | "signal">,
): Promise<QueryResult> {
  return executeQuery({
    ...options,
    session: source.session,
    capabilities: source.capabilities,
    limits: source.limits,
    elapsedMs: source.elapsedMs,
    query,
    access: policy === "engine" ? access : null,
    appliedAccess: policy === "statement" ? access : null,
  });
}

/**
 * Corre una sentencia del modelo sobre las copias guardadas de sus datasets (ADR 0272). No toca
 * ninguna fuente: no ocupa un lugar de sus conexiones ni pregunta por el umbral de aviso, y se
 * puede leer aunque una esté llena o caída. Lo demás es igual que en la fuente: quien pide tiene
 * que poder ejecutar, valen los límites de las conexiones de donde salieron las copias (de cada
 * uno, el más bajo) y queda en el historial.
 */
async function runOnCopies(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: Pick<QueryRunRequest, "page" | "runId" | "limits" | "signal" | "origin" | "agentAnswer">,
  target: Extract<QueryRunTarget, { kind: "model" }>,
  copies: readonly { id: string; connectionId: string }[],
  started: number,
): Promise<QueryRunResponse> {
  const { current, resource } = await authorize(deps, actor, workspaceId, target, request.page);
  const { statement, access, governed } = target;
  const { signal } = request;
  const runId = request.runId ?? uuidv7();
  const connectionIds = [...new Set(copies.map((copy) => copy.connectionId))];
  const outcome: Outcome = { hash: null };
  try {
    const { store } = deps;
    if (store === undefined) throw new AppError("internal", "There is no store to read copies");
    // Una conexión que se está quitando tampoco se consulta por su copia.
    const sources = await Promise.all(
      connectionIds.map((connectionId) => sourceOf(deps, workspaceId, connectionId)),
    );
    const prepared = statementAsPrepared(statement, store.dialect);
    assertReadOnly(prepared.skeleton, store.dialect);
    outcome.hash = queryFingerprint(deps.fingerprintKey, prepared, access);
    // Lo que un agente recibe lo decide cada conexión de donde salió una copia (ADR 0271): basta una
    // que no lo dé para que la sentencia, que las junta, no corra.
    const { origin, agentAnswer } = request;
    for (const { row } of sources) assertAgentOutput(deps, row, { origin, agentAnswer });
    const lowest = lowestLimits(sources.map((one) => one.row));
    const limits = runLimits(deps, lowest, false, request.limits, access);
    const begun = performance.now();
    const { session, capabilities } = await openStore(store, savedPlaceOf(workspaceId), {
      timeoutMs: limits.timeoutMs,
      signal,
    });
    try {
      outcome.result = await execute(
        { session, capabilities, limits, elapsedMs: performance.now() - begun },
        { query: statement, access, policy: "statement" },
        { signal },
      );
    } finally {
      await closeWithin(session, CLOSE_GRACE_MS);
    }
  } catch (error) {
    // Sin copias que nombrar, a quien repite la pregunta no le quedaría nada que cambiar.
    if (copies.length > 0 && isStoreMissingTable(error)) {
      throw new SavedCopyGone(copies.map((copy) => copy.id));
    }
    outcome.error = error;
  }
  const durationMs = Math.max(0, Math.round(performance.now() - started));
  const [connectionId = null, ...others] = connectionIds;
  await record(
    deps,
    {
      id: runId,
      actor: current,
      workspaceId,
      origin: request.origin,
      resolved: null,
      // La fila del historial nombra una sola conexión: si las copias son de varias, ninguna.
      connectionId: others.length === 0 ? connectionId : null,
      durationMs,
      governed,
    },
    outcome,
  );
  const { result } = outcome;
  if (result === undefined) {
    const seesWhole = (id: string) =>
      hasFullConnectionAccess(
        deps.db,
        current,
        { workspaceId, connectionId: id },
        readerOf(request.origin),
      ).catch(() => false);
    // Como en la fuente: con política de por medio, el mensaje va solo a quien ve todo lo que hay en
    // las conexiones de todas las copias.
    const canSeeSource =
      can(current, "query.edit", resource) &&
      (!governed || (await Promise.all(connectionIds.map(seesWhole))).every(Boolean));
    throw answerError(outcome.error, runId, canSeeSource, governed);
  }
  return {
    runId,
    columns: result.columns.map(({ name, type }) => ({ name, type })),
    rows: result.rows,
    truncated: result.truncated,
    truncatedBy: result.truncatedBy,
    origin: "source",
    ageSeconds: null,
    expiresAt: null,
    durationMs,
    stale: false,
    refresh: null,
    // De cuándo es cada copia lo sabe quien le preguntó al modelo.
    saved: null,
  };
}

async function runOnce(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryRunRequest,
  saved: SavedChoice & { started: number },
): Promise<QueryRunResponse> {
  const { started } = saved;
  const { current, resource, viaPage } = await authorize(
    deps,
    actor,
    workspaceId,
    request.target,
    request.page,
  );

  const runId = request.runId ?? uuidv7();
  const progress: Progress = {};
  const outcome: Outcome = { hash: null };
  const signal = request.signal;
  const background = request.background === true;
  let copy: SavedCopy | null = null;
  let sources: readonly ChainSource[] = [];
  try {
    const ready = await prepareRun(deps, current, workspaceId, request, progress, saved);
    const { resolved, row, querySource, prepared, access, stamp, hash } = ready;
    copy = ready.copy;
    sources = ready.sources;
    // Una copia guardada no lanza trabajos en la fuente: se lee como cualquier tabla del almacén.
    const driver = copy === null ? request.driver : undefined;
    outcome.hash = hash;
    assertAgentOutput(deps, row, request);
    request.onAccess?.(stamp);
    const { pushdown } = request;
    if (pushdown !== undefined && (background || request.driver !== undefined)) {
      throw new AppError("internal", "A grouped query only runs within the request");
    }
    // Con la decisión de este mismo llamado: una columna que pasó a oculta o vacía no se lee,
    // aunque quien arma la consulta la haya visto antes.
    const { target } = request;
    // Lo que arma la fuente en vez de la consulta: lo agrupado (ADR 0226) o una sentencia del
    // modelo. Las dos ya llevan la política dentro, y `appliedAccess` dice cuál.
    const pushed =
      target.kind === "model"
        ? target.statement
        : pushdown === undefined
          ? null
          : compileShapeQuery(
              pushdown,
              prepared,
              querySource.dialect,
              access,
              pushdownColumnsOf(request, resolved, access),
            );
    request.onDialect?.(querySource.dialect);
    const appliedAccess = target.kind === "model" ? target.access : access;
    const limits = runLimits(deps, row, background, request.limits, access);
    const sourceId = resolved.connectionId;
    // El umbral de aviso de la conexión (ADR 0090). Se hace cumplir aquí, en el único camino que
    // va a la fuente, con la estimación de esta misma ejecución: no depende de que quien llama
    // (la pantalla, el agente, otra ruta) haya estimado antes ni de lo que sabía al abrirse. Lo
    // que sale de la caché no lee de la fuente y no pasa por aquí.
    const thresholdBytes = confirmReadBytesOf(row);
    const confirmation: ReadConfirmation | undefined =
      thresholdBytes === null
        ? undefined
        : {
            thresholdBytes,
            accepted: request.confirmRead,
            // El precalentado y el refresco de lo vencido corren sin nadie que confirme: siguen, y
            // quedan anotados (el refresco, por decisión del equipo del 22-nov-2026, ADR 0111). Quien
            // recibió lo vencido ya tiene su respuesta y no hay a quién preguntarle; sin esto, en
            // una conexión con umbral lo vencido nunca se refrescaría solo. Lo que pide una página
            // publicada que declara el dataset tampoco pregunta: publicarla fue la confirmación de
            // quien la publicó (ADR 0183, punto 11), y quien la mira no tiene cómo confirmar.
            unattended: isBackgroundRun(request.origin, request.cache) || viaPage,
            onPassed: (passed) => {
              outcome.readPassed = { ...passed, thresholdBytes };
            },
          };

    // Abrir, leer y cerrar. `begun` es desde cuándo corre el tiempo de la consulta.
    const readSource = async (begun: number): Promise<QueryResult> => {
      const { session, capabilities } = await openSource(
        deps,
        querySource,
        { workspaceId, connectionId: sourceId },
        { timeoutMs: limits.timeoutMs, signal, elapsedMs: performance.now() - begun },
      );
      try {
        const elapsedMs = performance.now() - begun;
        // Una fuente que lanza trabajos la conduce quien llama; lo que entrega igual lo lee el
        // motor, aquí, con la decisión de acceso de quien pide.
        const source: DrivenSession & { elapsedMs?: number } =
          driver === undefined
            ? { session, capabilities, limits, elapsedMs }
            : await driver({
                session,
                capabilities,
                query: prepared,
                limits,
                signal,
                elapsedMs,
                sourceMaxRows: sourceRowLimit(limits, access),
                confirmRead: (estimatedBytesRead) =>
                  passReadConfirmation(confirmation, estimatedBytesRead, rowsHeldBack(access)),
              });
        return await execute(
          source,
          pushed === null
            ? { query: prepared, access, policy: "engine" }
            : { query: pushed, access: appliedAccess, policy: "statement" },
          {
            // Las filas que no le tocan se quedan en la fuente, si ella lo sabe hacer igual. Una
            // fuente que lanza trabajos entrega lo que corrió quien la conduce.
            prefilter:
              pushed === null && access !== null && driver === undefined
                ? rowPrefilter(prepared, querySource.dialect, access)
                : null,
            readConfirmation: confirmation,
            signal,
          },
        );
      } finally {
        await closeWithin(session, CLOSE_GRACE_MS);
      }
    };

    // Pasos 6 a 8: ir a la fuente. `since` es desde cuándo corre el tiempo de la consulta: lo que
    // se esperó a otra petición que calculaba lo mismo también cuenta, así ninguna pasa de su
    // límite (ADR 0041). Lo que se espera por un lugar en la conexión no cuenta (ADR 0034).
    const fromSource = async (since: number): Promise<QueryResult> => {
      // Una copia guardada no toca la fuente: no ocupa un lugar de su conexión, y se puede leer
      // aunque la fuente esté llena o caída. Cuántas se leen a la vez lo cuida el almacén, por
      // espacio (ADR 0105).
      // Un dataset encadenado tampoco: lee de las copias.
      if (copy !== null || resolved.connectionId === null) return readSource(since);
      const { connectionId } = resolved;
      // Un lugar en la conexión: las que no caben esperan su turno en una cola corta, y si la cola
      // está llena o el turno no llega a tiempo, la respuesta es "demasiadas peticiones". Va
      // después de la caché y solo lo toma quien calcula: lo que sale de ella no ocupa lugar, y
      // veinte peticiones iguales no ocupan veinte lugares (ADR 0041).
      const asked = performance.now();
      const ownSlot =
        request.slot ??
        (await acquireSlot(
          deps.db,
          connectionId,
          slotPolicyFor(deps.concurrency, row.queryMaxConcurrent),
          {
            userId: current.userId,
            holdMs: limits.timeoutMs + SLOT_MARGIN_MS,
            wait: true,
            background: isBackgroundRun(request.origin, request.cache),
            signal,
            logger: deps.logger,
            afterRelease: deps.afterSlotRelease,
          },
        ));
      if (ownSlot === null) throw new AppError("internal", "The slot was not taken");
      // El tiempo corre desde que se tiene lugar: la espera por el lugar se descuenta.
      const begun = since + (performance.now() - asked);
      try {
        return await readSource(begun);
      } finally {
        // El lugar que tomó el motor lo suelta el motor; el que trajo quien llama, quien llama.
        if (request.slot === undefined) {
          await releaseOwnSlot(deps.logger, ownSlot, { workspaceId, connectionId });
        }
      }
    };

    // Paso 5: la caché (ADR 0041). Solo la versión publicada de un dataset, con una política que
    // guarde. La decisión de acceso ya está tomada (`prepareRun`) y entra en la llave por la
    // huella. Va igual para lo que corre directo y para lo que corre por la cola, que decide de
    // nuevo al correr.
    const cacheConnection = resolved.connectionId;
    // Un dataset encadenado no guarda en la caché: lo que lee cambia con cada copia de sus orígenes.
    const publishedVersion =
      cacheConnection !== null &&
      resolved.dataset !== null &&
      resolved.dataset.source === "published" &&
      resolved.dataset.version !== null &&
      request.cache !== "off"
        ? {
            datasetId: resolved.dataset.id,
            version: resolved.dataset.version,
            connectionId: cacheConnection,
          }
        : null;
    const plan =
      publishedVersion === null
        ? null
        : await planCache(deps, workspaceId, {
            ...publishedVersion,
            // Otra consulta sobre los mismos valores es otra llave.
            fingerprint:
              pushdown === undefined
                ? hash
                : pushdownFingerprint(deps.fingerprintKey, hash, pushdown, request.pushdownColumns),
            // El refresco de lo vencido guarda bajo la llave de quien lo recibió: sus límites.
            limits: request.cache === "refresh" ? (request.cacheKeyLimits ?? limits) : limits,
            // La fuente que lanza trabajos y corre en serverless no guarda lo que refresca la
            // cola (ADR 0041): lo vencido no se entrega ahí.
            // Lo agrupado no se entrega vencido: el refresco de fondo vuelve a correr la consulta
            // del dataset, no esta.
            // Tampoco lo de una copia guardada: volver a leerla no la pone al día.
            staleAllowed:
              pushdown === undefined &&
              copy === null &&
              !(
                querySource.kind === "connector" &&
                querySource.connector.manifest.capabilities.includes("async_jobs") &&
                deps.refresh?.asyncSourcesStore !== true
              ),
            secretsStamp: () =>
              sealedSecretsStamp(deps.db, {
                workspaceId,
                connectionId: publishedVersion.connectionId,
              }),
            // Las tablas de una conexión de archivos son solo suyas (ADR 0064): recargar una
            // cambia lo que ven las consultas de esa conexión, no las de otra.
            // Una copia guardada no cambia nunca: su número basta.
            storeStamp:
              copy !== null
                ? copyStampOf(copy)
                : querySource.kind === "store"
                  ? () =>
                      storeStamp(deps.db, {
                        workspaceId,
                        connectionId: publishedVersion.connectionId,
                      })
                  : null,
          });
    if (plan === null) {
      if (request.cache === "fill") throw new QueryPrewarmSkipped("no_cache");
      if (request.cache === "refresh") throw new QueryRefreshSkipped("no_cache");
      outcome.result = await fromSource(performance.now());
    } else if (request.cache === "refresh") {
      // El refresco de lo vencido (ADR 0111): recalcula la llave de quien recibió lo vencido, sin
      // esperar a nadie. Si lo que se pidió ya no es de esa llave, no guarda nada.
      const key = request.cacheKeyLimits;
      if (
        key !== undefined &&
        (key.maxRows !== limits.maxRows ||
          key.maxResultBytes !== limits.maxResultBytes ||
          key.maxBytesRead !== limits.maxBytesRead)
      ) {
        throw new QueryRefreshSkipped("limits_changed");
      }
      outcome.result = await refreshInCache(plan, () => fromSource(performance.now()));
    } else if (background) {
      // La cola mira la caché antes de ir a la fuente y guarda al terminar, con la misma llave,
      // pero no se une a la espera compartida (ADR 0041, "Integración con las tareas 11 y 17").
      const hit = await peekCache(plan);
      if (hit === null) {
        // Lo que guarde vale desde que empezó a correr: una consulta larga lee al empezar.
        const startedAt = plan.deps.now();
        outcome.result = await fromSource(performance.now());
        await storeInCache(plan, outcome.result, startedAt);
      } else {
        outcome.result = hit.result;
        outcome.cached = hit.cached;
      }
    } else {
      if (request.cache === "fill" && (await peekCache(plan)) !== null) {
        throw new QueryPrewarmSkipped("fresh");
      }
      const waiting = performance.now();
      const served = await serveFromCache(plan, () => fromSource(waiting), {
        limits,
        signal,
        // El precalentado recalcula lo vencido, no lo recibe (ADR 0043).
        deliverStale: request.cache !== "fill",
      });
      outcome.result = served.result;
      if (served.cached !== null) outcome.cached = served.cached;
      if (served.stale) {
        // Lo vencido se entrega ya; refrescarlo es cosa de la cola, y nunca estorba la respuesta.
        outcome.stale = {
          refresh: await requestRefresh(deps, current, workspaceId, {
            datasetId: publishedVersion?.datasetId ?? "",
            key: plan.key.digest,
            params: request.params,
            limits,
            origin: request.origin,
            // Quien solo ve recibió lo vencido por la página: el refresco se autoriza igual que su
            // lectura, por ella, al pedirse y otra vez al correr (ADR 0183, punto 10).
            ...(viaPage && request.page !== undefined ? { page: request.page } : {}),
          }),
        };
      }
    }
  } catch (error) {
    // La ejecución sigue en otra llamada: no es un resultado ni una falla, no deja rastro aún.
    if (
      error instanceof QuerySuspended ||
      error instanceof QueryPrewarmSkipped ||
      error instanceof QueryRefreshSkipped
    ) {
      throw error;
    }
    if (copy !== null && isStoreMissingTable(error)) throw new SavedCopyGone([copy.id]);
    const goneSources = await goneCopies(deps.db, sources, error);
    if (goneSources.length > 0) throw new SavedCopyGone(goneSources);
    // Falta confirmar la lectura (ADR 0090): la fuente solo estimó. No es una ejecución ni una
    // falla: no deja fila en el historial, y quien pide decide con lo que dice el rechazo.
    if (isReadConfirmationRequired(error)) {
      deps.logger.info("query.run.confirmation_required", {
        workspaceId,
        connectionId: progress.connectionId ?? null,
        datasetId: progress.resolved?.dataset?.id ?? null,
        origin: request.origin,
      });
      throw error;
    }
    outcome.error = error;
  }

  const governed = progress.governed ?? false;
  const durationMs = Math.max(0, Math.round(performance.now() - started + (request.priorMs ?? 0)));
  await record(
    deps,
    {
      id: runId,
      actor: current,
      workspaceId,
      origin: request.origin,
      resolved: progress.resolved ?? null,
      connectionId: progress.connectionId ?? null,
      durationMs,
      governed,
    },
    outcome,
  );
  if (outcome.readPassed?.outcome === "unattended") {
    await noteUnconfirmedRead(
      deps,
      {
        id: runId,
        actor: current,
        workspaceId,
        origin: request.origin,
        resolved: progress.resolved ?? null,
        connectionId: progress.connectionId ?? null,
        pageId: viaPage && request.page !== undefined ? request.page.pageId : null,
      },
      outcome.readPassed,
    );
  }
  const { result } = outcome;
  if (!result) {
    // Con una política de por medio, el mensaje de la fuente y los nombres de sus columnas van
    // solo a quien ve toda la conexión. Sin política, a quien edita la consulta, como siempre.
    // Lo que responde la cola queda guardado en la fila de la consulta larga: con una política
    // de por medio, eso no los lleva, tampoco para quien ve todo (ADR 0032, como el historial).
    const access = progress.access ?? null;
    const connectionId = progress.connectionId ?? null;
    const canSeeSource =
      !(background && governed) &&
      can(current, "query.edit", resource) &&
      // Lo del modelo lleva el acceso dentro de la sentencia: con política, cuenta como si lo
      // trajera fuera.
      ((access === null && !(governed && request.target.kind === "model")) ||
        connectionId === null ||
        // Si no se puede saber, no se muestra.
        (await hasFullConnectionAccess(
          deps.db,
          current,
          { workspaceId, connectionId },
          readerOf(request.origin),
        ).catch(() => false)));
    throw answerError(outcome.error, runId, canSeeSource, governed, progress.typed);
  }
  // Las columnas de una consulta agrupada no son las del dataset: no dicen nada de su esquema. Las
  // de una copia guardada se compararon al copiarla.
  if (request.pushdown === undefined && copy === null) {
    await noteResultSchema(
      deps,
      current,
      workspaceId,
      progress.resolved ?? null,
      progress.access ?? null,
      result,
    );
  }
  request.onColumnSettings?.(columnSettingsOf(request.target, progress.resolved, result.columns));
  return {
    runId,
    columns: result.columns.map((column) => ({
      name: column.name,
      type: column.type,
      ...(column.masked === true ? { masked: true as const } : {}),
    })),
    rows: result.rows,
    truncated: result.truncated,
    truncatedBy: result.truncatedBy,
    origin: outcome.cached ? "cache" : "source",
    ageSeconds: outcome.cached?.ageSeconds ?? null,
    expiresAt: outcome.cached?.expiresAt ?? null,
    durationMs,
    stale: outcome.stale !== undefined,
    refresh: outcome.stale?.refresh ?? null,
    saved: savedNote(copy, sources, deps.now?.() ?? new Date()),
  };
}

/** Lo que se va a copiar, para quien lo guarda. */
export interface CopySource {
  /** La conexión que se leyó; `null` en un dataset que lee de otros. */
  readonly connectionId: string | null;
  /** De qué copias salió, en uno que lee de otros; `null` en los demás. */
  readonly inputs: SavedCopyInputs | null;
  /** El número de la versión publicada que corre. */
  readonly version: number;
  /** De qué sale la copia (`copyFingerprint`): vale mientras eso siga igual. */
  readonly fingerprint: string;
  /** Cuándo se empezó a leer la fuente; en uno que lee de otros, la más vieja de sus copias. */
  readonly readAt: Date;
}

export interface DatasetCopyRequest {
  datasetId: string;
  /** Lo que quien pide aceptó leer, si la conexión tiene umbral de aviso (ADR 0090). */
  confirmRead?: { bytesRead: number | null } | undefined;
  /** Las filas más que puede tener. Una más y falla: una copia nunca queda a medias. */
  maxRows: number;
  /** El plazo de todo: estimar, leer y guardar. */
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

/**
 * Lee entera la versión publicada de un dataset y se la pasa a quien la guarda en el almacén (F4
 * tarea 3, ADR 0269). Es el mismo camino de una ejecución hasta la fuente: permiso, parámetros,
 * solo lectura, lugar en la conexión, confirmación de lectura, historial y registro. Cambia en dos
 * cosas:
 *
 * - No aplica la política del dataset: la copia tiene todas las filas y todas las columnas, y la
 *   decisión de cada persona se aplica al leerla. Por eso solo la hace quien ve toda la conexión
 *   (`assertFullConnectionAccess`).
 * - No devuelve filas: solo lo que devuelva `consume`, que es quien las escribe.
 *
 * Corre como trabajo de segundo plano en el reparto de lugares: no le quita más de la mitad de la
 * conexión a quien está mirando páginas.
 */
export async function copyDataset<T>(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: DatasetCopyRequest,
  consume: (stream: ResultStream, source: CopySource) => Promise<T>,
): Promise<{ runId: string; value: T }> {
  // Un origen refrescado justo entre que se eligió su copia y se leyó: se vuelve a empezar.
  const gone = new Set<string>();
  for (;;) {
    try {
      return await copyOnce(deps, actor, workspaceId, request, consume, gone);
    } catch (error) {
      if (!(error instanceof SavedCopyGone)) throw error;
      for (const copyId of error.copyIds) gone.add(copyId);
      deps.logger.info("query.run.saved_copy_gone", { workspaceId, copyIds: error.copyIds });
    }
  }
}

async function copyOnce<T>(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: DatasetCopyRequest,
  consume: (stream: ResultStream, source: CopySource) => Promise<T>,
  gone: ReadonlySet<string>,
): Promise<{ runId: string; value: T }> {
  const started = performance.now();
  const target = {
    kind: "dataset",
    datasetId: request.datasetId,
    source: "published",
  } as const;
  const { current, resource } = await authorize(deps, actor, workspaceId, target);
  const runId = uuidv7();
  const progress: Progress = {};
  const outcome: Outcome = { hash: null };
  let columns: QueryResult["columns"] = [];
  let value: { readonly saved: T } | undefined;
  let sources: readonly ChainSource[] = [];
  try {
    const ready = await prepareRun(
      deps,
      current,
      workspaceId,
      { target, params: {}, origin: "refresh" },
      progress,
      {
        mode: "live",
        avoid: gone,
      },
    );
    const { resolved, row, querySource, prepared, hash } = ready;
    sources = ready.sources;
    outcome.hash = hash;
    const { connectionId } = resolved;
    const connectionTarget = { workspaceId, connectionId };
    // Copiarlo es llevarse todo lo que entrega la consulta: la conexión entera o, si lee de otros,
    // sus orígenes enteros (ya lo exigió `prepareRun`).
    if (connectionId !== null) {
      await assertFullConnectionAccess(deps.db, current, { workspaceId, connectionId });
    }
    const published = resolved.dataset?.published;
    const version = resolved.dataset?.version;
    if (!published || version === null || version === undefined) {
      throw new AppError("internal", "The published version is missing");
    }
    const blockers = copyBlockers(resolved.parameters, prepared.template);
    if (blockers.parameters.length > 0 || blockers.variables.length > 0) {
      throw savedBlockedError(blockers);
    }
    // Lo que baja la conexión vale igual, menos el tope de filas: ese cuida lo que recibe una
    // persona, y al leer la copia se aplica. Los bytes leídos sí los cuida la conexión.
    const limits = {
      maxRows: request.maxRows,
      timeoutMs: request.timeoutMs,
      maxBytesRead: runLimits(deps, row, true, undefined, null).maxBytesRead,
    };
    const thresholdBytes = confirmReadBytesOf(row);
    // La huella se arma antes de abrir la fuente: si la conexión cambia entre medio, la copia queda
    // con el estado de antes y no vale, en vez de pasar por una del estado nuevo. En un dataset que
    // lee de otros, las copias ya se eligieron: su huella es la de lo elegido. Averiguarla aquí
    // anotaría un cambio que esas copias no traen.
    const stamp =
      connectionId === null
        ? ready.sourcesStamp
        : await currentConnectionStamp(deps.db, { workspaceId, connectionId });
    if (stamp === null) {
      throw new AppError("not_found", "A source of this dataset is not available");
    }
    const fingerprint = copyFingerprint({
      connectionId,
      connectionStamp: stamp,
      versionId: published.versionId,
      context: copyContext(prepared.context),
    });
    // Las copias de los orígenes no ocupan un lugar en ninguna conexión.
    const slot =
      connectionId === null
        ? null
        : await acquireSlot(
            deps.db,
            connectionId,
            slotPolicyFor(deps.concurrency, row.queryMaxConcurrent),
            {
              userId: current.userId,
              holdMs: limits.timeoutMs + SLOT_MARGIN_MS,
              wait: true,
              background: true,
              signal: request.signal,
              logger: deps.logger,
              afterRelease: deps.afterSlotRelease,
            },
          );
    if (connectionId !== null && slot === null) {
      throw new AppError("internal", "The slot was not taken");
    }
    const begun = performance.now();
    try {
      const { session, capabilities } = await openSource(deps, querySource, connectionTarget, {
        timeoutMs: limits.timeoutMs,
        signal: request.signal,
      });
      try {
        const now = deps.now?.() ?? new Date();
        const readAt = new Date(
          Math.min(now.getTime(), ...sources.map((source) => source.copy.readAt.getTime())),
        );
        const inputs: SavedCopyInputs | null =
          connectionId !== null
            ? null
            : {
                sources: [
                  ...new Map(sources.map((source) => [source.datasetId, source.copy.id])),
                ].map(([datasetId, copyId]) => ({ datasetId, copyId })),
              };
        const read = await streamQuery(
          {
            session,
            capabilities,
            query: prepared,
            limits,
            readConfirmation:
              thresholdBytes === null
                ? undefined
                : {
                    thresholdBytes,
                    accepted: request.confirmRead,
                    onPassed: (passed) => {
                      outcome.readPassed = { ...passed, thresholdBytes };
                    },
                  },
            signal: request.signal,
            elapsedMs: performance.now() - begun,
          },
          (stream) => {
            columns = stream.columns;
            return consume(stream, { connectionId, inputs, version, fingerprint, readAt });
          },
        );
        outcome.copied = read.stats;
        value = { saved: read.value };
      } finally {
        await closeWithin(session, CLOSE_GRACE_MS);
      }
    } finally {
      if (slot !== null && connectionId !== null) {
        await releaseOwnSlot(deps.logger, slot, { workspaceId, connectionId });
      }
    }
  } catch (error) {
    // Falta confirmar la lectura: la fuente solo estimó. No es una falla ni una ejecución.
    if (isReadConfirmationRequired(error)) throw error;
    const goneSources = await goneCopies(deps.db, sources, error);
    if (goneSources.length > 0) throw new SavedCopyGone(goneSources);
    outcome.error = error;
  }
  const governed = progress.governed ?? false;
  await record(
    deps,
    {
      id: runId,
      actor: current,
      workspaceId,
      origin: "refresh",
      resolved: progress.resolved ?? null,
      connectionId: progress.connectionId ?? null,
      durationMs: Math.max(0, Math.round(performance.now() - started)),
      governed,
    },
    outcome,
  );
  if (value === undefined) {
    const connectionId = progress.connectionId ?? null;
    const canSeeSource =
      can(current, "query.edit", resource) &&
      (connectionId === null ||
        (await hasFullConnectionAccess(deps.db, current, { workspaceId, connectionId }).catch(
          () => false,
        )));
    throw answerError(outcome.error, runId, canSeeSource, governed, progress.typed);
  }
  await noteResultSchema(deps, current, workspaceId, progress.resolved ?? null, null, { columns });
  return { runId, value: value.saved };
}

/** Pide el refresco de lo vencido que se acaba de entregar. Nunca lanza ni espera a la fuente. */
async function requestRefresh(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  input: Omit<Parameters<RefreshQueue["submit"]>[0], "actor" | "workspaceId">,
): Promise<RefreshState> {
  const queue = deps.refresh;
  if (queue === undefined) return "unavailable";
  try {
    return await queue.submit({ ...input, actor, workspaceId });
  } catch (error) {
    deps.logger.warn("query.refresh.failed", { datasetId: input.datasetId, error });
    return "unavailable";
  }
}

/** Lo que una fuente sabe decir de lo que costaría una consulta, sin ejecutarla. */
export type QueryEstimate =
  /** La fuente no sabe estimar (no declara `estimate`): no se abrió ninguna sesión. */
  | { kind: "unsupported" }
  /** Sabe estimar, pero esta vez no informó ni bytes ni filas. No se inventa un número. */
  | { kind: "unknown"; maxBytesRead: number; confirmReadBytes: number | null }
  /** Lo que informó la fuente. Un dato que no informó va vacío. */
  | {
      kind: "estimated";
      bytesRead: number | null;
      rows: number | null;
      /** El tope de bytes leídos que valdría al ejecutar (instalación, conexión y petición). */
      maxBytesRead: number;
      /** Los bytes estimados pasan ese tope: ejecutar no iría a la fuente (ADR 0031, paso 6). */
      overLimit: boolean;
      /**
       * Desde cuántos bytes leídos la conexión pide confirmar antes de ejecutar (su umbral, en
       * bytes), o nada si no pide. No es un límite: con la confirmación, la consulta corre.
       */
      confirmReadBytes: number | null;
      /**
       * Ejecutar pediría confirmación: la conexión tiene umbral y los bytes estimados lo alcanzan,
       * o la fuente no informó bytes y entonces no se puede saber. Es un adelanto para quien mira
       * antes de decidir; quien lo hace cumplir es `runQuery`, con su propia estimación.
       */
      overConfirm: boolean;
      /**
       * La fuente informó, pero el número no se entrega: quien pide tiene un filtro de filas, y lo
       * que la fuente estima es de antes de ese filtro. `bytesRead` y `rows` van vacíos; `overLimit`
       * y `overConfirm` sí se calculan con lo que informó la fuente.
       */
      withheld: boolean;
    };

export interface QueryEstimateRequest {
  target: Exclude<QueryRunTarget, { kind: "stored" }>;
  /** Los valores, sin revisar. */
  params: unknown;
  /** Los límites que quien pide ejecutaría; solo cuenta `maxBytesRead` y el tiempo. */
  limits?: LowerLimits | undefined;
  signal?: AbortSignal | undefined;
}

/** Un número que la fuente informa: entero desde 0, o nada. */
function reportedCount(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

/**
 * Estima antes de ejecutar (tarea 30 de F1, ADR 0090): lo que la fuente dice que costaría la
 * consulta, sin ejecutarla. Los pasos 1 a 4 son los de `runQuery` (el permiso `query.edit`, el
 * acceso a datos, los parámetros y el filtro de solo lectura), y de ahí sale a la fuente solo por
 * `session.estimate`: nunca por `execute` ni `start`. Una estimación no es una ejecución: no deja
 * fila en el historial y no toca la caché. Deja una línea en el registro, sin valores.
 *
 * - Una fuente que no declara `estimate` (o cuya sesión no lo trae) responde `unsupported`, sin
 *   abrir la sesión.
 * - Una que lo declara y no informa nada responde `unknown`.
 * - Con una política de por medio no se devuelve `rows`: es el conteo sin el filtro de filas.
 * - Con un filtro de filas de por medio tampoco se devuelven los bytes (`withheld`): en una fuente
 *   que los calcula desde las filas del plan (Postgres: filas por ancho) son ese mismo conteo, y
 *   cambian con los valores. Quien no ve una fila no averigua así cuántas hay. Y el tope contra el
 *   que se dice `overLimit` es el de la instalación y la conexión, sin lo que baje la petición
 *   (`runLimits`, igual que al ejecutar): si no, bajándolo de a poco se recupera el número.
 * - Toma un lugar en la conexión y se corta con el mismo plazo que una ejecución: el tope de
 *   consultas a la vez de la conexión (tarea 11) vale también para quien estima.
 */
export async function estimateQuery(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryEstimateRequest,
): Promise<QueryEstimate> {
  const { current, resource } = await authorize(deps, actor, workspaceId, request.target);
  const progress: Progress = {};
  const signal = request.signal;
  try {
    const { resolved, row, querySource, prepared, access } = await prepareRun(
      deps,
      current,
      workspaceId,
      // Estimar es de la persona que edita: un agente no lo pide.
      { ...request, origin: "editor" },
      progress,
    );
    const limits = runLimits(deps, row, false, request.limits, access);
    const declared =
      querySource.kind === "connector"
        ? querySource.connector.manifest.capabilities
        : querySource.store.capabilities;
    const line = {
      workspaceId,
      connectionId: resolved.connectionId,
      datasetId: resolved.dataset?.id ?? null,
    };
    const sourceId = resolved.connectionId;
    // Sobre las copias de un dataset encadenado no hay nada que estimar.
    if (!declared.includes("estimate") || sourceId === null) {
      deps.logger.info("query.estimate", { ...line, kind: "unsupported" });
      return { kind: "unsupported" };
    }
    const started = performance.now();
    const slot = await acquireSlot(
      deps.db,
      sourceId,
      slotPolicyFor(deps.concurrency, row.queryMaxConcurrent),
      {
        userId: current.userId,
        holdMs: limits.timeoutMs + SLOT_MARGIN_MS,
        wait: true,
        signal,
        logger: deps.logger,
        afterRelease: deps.afterSlotRelease,
      },
    );
    if (slot === null) throw new AppError("internal", "The slot was not taken");
    try {
      const { session } = await openSource(
        deps,
        querySource,
        { workspaceId, connectionId: sourceId },
        { timeoutMs: limits.timeoutMs, signal },
      );
      try {
        const estimator = session.estimate;
        if (estimator === undefined) {
          deps.logger.info("query.estimate", { ...line, kind: "unsupported" });
          return { kind: "unsupported" };
        }
        const told = await withinTime(
          limits.timeoutMs,
          signal,
          (callSignal) =>
            estimator.call(
              session,
              { sql: prepared.sql, params: prepared.params },
              { signal: callSignal },
            ),
          () => {},
          performance.now() - started,
        );
        // Lo que estima la fuente es de antes del filtro de filas: a quien tiene uno no se le
        // entrega el número, y el tope contra el que se compara no es uno que pueda mover
        // (`runLimits`).
        const withheld = rowsHeldBack(access);
        const reported = reportedCount(told.bytesRead);
        const rows = access === null ? reportedCount(told.rows) : null;
        const maxBytesRead = limits.maxBytesRead;
        const confirmReadBytes = confirmReadBytesOf(row);
        if (reported === null && reportedCount(told.rows) === null) {
          deps.logger.info("query.estimate", { ...line, kind: "unknown" });
          return { kind: "unknown", maxBytesRead, confirmReadBytes };
        }
        deps.logger.info("query.estimate", {
          ...line,
          kind: "estimated",
          bytesRead: reported,
          rows,
        });
        return {
          kind: "estimated",
          bytesRead: withheld ? null : reported,
          rows,
          maxBytesRead,
          overLimit: reported !== null && reported > maxBytesRead,
          confirmReadBytes,
          overConfirm:
            confirmReadBytes !== null && (reported === null || reported >= confirmReadBytes),
          withheld,
        };
      } finally {
        await closeWithin(session, CLOSE_GRACE_MS);
      }
    } finally {
      await releaseOwnSlot(deps.logger, slot, { workspaceId, connectionId: sourceId });
    }
  } catch (error) {
    const governed = progress.governed ?? false;
    const access = progress.access ?? null;
    const connectionId = progress.connectionId ?? null;
    // Como al ejecutar: el mensaje de la fuente va a quien edita la consulta y, con una política
    // de por medio, además ve toda la conexión. Si no se puede saber, no se muestra.
    const canSeeSource =
      can(current, "query.edit", resource) &&
      (access === null ||
        connectionId === null ||
        (await hasFullConnectionAccess(deps.db, current, { workspaceId, connectionId }).catch(
          () => false,
        )));
    deps.logger.warn("query.estimate.failed", {
      workspaceId,
      connectionId,
      errorCode: isAppError(error) ? error.code : "internal",
      errorClass: sourceErrorClass(error),
      reason: isAppError(error) ? (error.details.reason ?? null) : null,
    });
    throw answerError(error, null, canSeeSource, governed, progress.typed);
  }
}

/**
 * ¿Recibiría quien pide hoy lo mismo que el resultado guardado con esta huella? Lo pregunta quien
 * entrega un resultado guardado (la cola, y la caché de la tarea 10 si le sirve): si la regla
 * cambió, no se entrega (ADR 0032, "Para las tareas que siguen", tarea 11).
 *
 * - Versión publicada: se vuelve a decidir y se compara la huella, también sin política contra
 *   con política, en los dos sentidos. Y el dataset tiene que seguir: borrarlo se lleva su
 *   política, y la decisión de un dataset que ya no existe sale vacía, igual que la de uno que
 *   nunca tuvo política. Hoy no hay regla que le dé ese resultado a nadie.
 * - SQL libre: hoy tiene que seguir viendo toda la conexión.
 *
 * `actor` es el de la petición, ya vuelto a leer de la base.
 */
export async function sameAccessToday(
  deps: Pick<QueryRunDeps, "db" | "fingerprintKey">,
  actor: Actor,
  workspaceId: string,
  stamp: AccessStamp,
): Promise<boolean> {
  if (stamp.kind === "connection") {
    return hasFullConnectionAccess(deps.db, actor, {
      workspaceId,
      connectionId: stamp.connectionId,
    });
  }
  const today = await datasetAccessDecision(deps.db, actor, {
    workspaceId,
    datasetId: stamp.datasetId,
  });
  // Se mira después de decidir, como al correr: si el dataset sigue, la decisión se tomó con su
  // política.
  const [still] = await deps.db
    .select({ id: dataset.id, connectionId: dataset.connectionId })
    .from(dataset)
    .where(and(eq(dataset.id, stamp.datasetId), eq(dataset.workspaceId, workspaceId)));
  // Lo de un dataset que lee de otros no se guarda para entregarlo después.
  if (!still || still.connectionId === null) return false;
  return decisionKey(deps.fingerprintKey, today) === stamp.key;
}

/**
 * Detiene en la fuente un trabajo que nadie va a recoger. Lo pide la cola (tarea 11) cuando una
 * consulta que ya lanzó su trabajo se cierra sin llegar a la fuente en esa llamada: quien la
 * pidió perdió el permiso o el acceso, o se borró el dataset. Sin esto el trabajo sigue en la
 * fuente hasta su propio tiempo, y hay fuentes que cobran por lo que leen.
 *
 * No lee ni entrega nada, así que no lleva decisión de acceso ni actor: es el servidor
 * deteniendo algo que él mismo lanzó. Lo que falle se anota con la clase del error, sin su
 * mensaje, y no se lanza: la consulta ya está cerrada.
 */
export async function stopSourceJob(
  deps: QueryRunDeps,
  target: { workspaceId: string; connectionId: string; ticket: JobTicket },
  timeoutMs: number,
): Promise<boolean> {
  try {
    const { session } = await withinTime(
      timeoutMs,
      undefined,
      (signal) =>
        openConnectionSession(
          { ...deps, log: deps.logger },
          { workspaceId: target.workspaceId, connectionId: target.connectionId, signal },
        ),
      (late) => {
        void closeWithin(late.session, CLOSE_GRACE_MS);
      },
    );
    try {
      if (session.stop === undefined) return false;
      await withinTime(
        timeoutMs,
        undefined,
        (signal) => session.stop?.(target.ticket, { signal }) ?? Promise.resolve(),
        () => {},
      );
      return true;
    } finally {
      await closeWithin(session, CLOSE_GRACE_MS);
    }
  } catch (error) {
    deps.logger.warn("query.job.stop_failed", {
      workspaceId: target.workspaceId,
      connectionId: target.connectionId,
      errorClass: sourceErrorClass(error) ?? (isAppError(error) ? error.code : "internal"),
    });
    return false;
  }
}
