/**
 * El contrato del conector: lo que el producto le pide a cualquier fuente de datos.
 *
 * Un conector son tres cosas:
 * - Su manifiesto (`manifest.ts`): lo que declara de sí mismo.
 * - `test`: prueba una conexión y devuelve un diagnóstico por pasos.
 * - `open`: abre una sesión contra la fuente. Sobre la sesión van los demás métodos.
 *
 * Reglas de la sesión, iguales para todos los conectores:
 * - Una sesión atiende un llamado a la vez, y mientras un resultado sigue abierto la sesión
 *   está ocupada: no recibe otro llamado hasta que ese resultado se cierre. Para consultar en
 *   paralelo se abren más sesiones; cuántas y por cuánto tiempo lo decide quien llama, no el
 *   conector.
 * - Quien abre una sesión siempre la cierra, también después de un error o de cancelar. Cerrar
 *   la sesión suelta además los resultados que hayan quedado abiertos.
 * - El conector no guarda nada entre sesiones y no ve nada de la app: ni la base, ni la caché,
 *   ni otras conexiones. Recibe sus datos de conexión ya validados y un contexto.
 * - Nunca abre una conexión de red por su cuenta: pide el destino a `context.network`.
 * - Nunca escribe un secreto en un error ni en el registro.
 *
 * Qué métodos tiene la sesión depende de lo que declara el manifiesto:
 * - Familia `sql`: `execute`. Familias `tabular` y `api`: `read`.
 * - `catalog`: `introspect`. `estimate`: `estimate`.
 * - `async_jobs`: `start`, `check`, `collect` y `stop`.
 *
 * Errores: un problema de la fuente se lanza como `SourceError`, con una de las siete clases.
 * Cualquier otra cosa que lance el conector se trata como una falla suya. El mensaje original
 * de la fuente no sale por la API por su cuenta: lo entrega la ruta a quien tiene permiso.
 *
 * Cancelar: cada llamado recibe una señal. Cuando se activa, el llamado pendiente debe terminar
 * pronto, con cualquier error, y soltar lo que tenía. Con la capacidad `cancel`, además se
 * detiene el trabajo en la fuente; sin ella, quien llama abandona el resultado.
 */
import { AppError, isAppError, type Logger } from "@mixto/core";
import type { SourceErrorData } from "./errors";
import { toSourceErrorData } from "./errors";
import { assertFieldValues, type ConnectorField, type FieldValues } from "./fields";
import { assertExecutionLimits, assertMaxResources } from "./limits";
import {
  type Capability,
  type ConfigOf,
  type ConnectorManifest,
  parseManifest,
  type ResourceOptionsOf,
} from "./manifest";
import type { ColumnInfo, CommonType, CommonValue, JsonValue, Row } from "./values";

// ── Lo que recibe el conector ──────────────────────────────────────────────────────────

/** A dónde quiere conectarse el conector, tal como lo escribió la persona. */
export interface NetworkTarget {
  readonly host: string;
  readonly port: number;
}

/** A dónde debe conectarse de verdad. */
export interface NetworkEndpoint {
  /** Una dirección ya revisada, o un extremo local si hay un transporte de por medio. */
  readonly host: string;
  readonly port: number;
  /** El nombre que escribió la persona: es el que se comprueba en el certificado. */
  readonly serverName: string;
}

/** A name with one or more servers behind it, listed in the DNS (SRV records). */
export interface NetworkService {
  readonly host: string;
  /** The service name, without its underscore: `mongodb` asks for `_mongodb._tcp`. */
  readonly service: string;
}

/**
 * La única puerta de un conector a la red. Quien la implementa revisa cada destino después de
 * resolver el nombre y antes de conectar, y es también el punto donde se suma un transporte (un
 * túnel) sin tocar ningún conector.
 */
export interface ConnectorNetwork {
  /**
   * Prepara el camino hasta un servidor y dice a dónde conectarse. Un destino no permitido se
   * rechaza con un `SourceError` de clase `configuration`.
   */
  endpoint(target: NetworkTarget): Promise<NetworkEndpoint>;
  /**
   * Asks the DNS which servers provide a service. The answer is **where one wants to go, not where
   * one may go**: each server still has to be requested from `endpoint`, as if a person had typed
   * it. Nothing is stored: every call asks again (ADR 0293).
   *
   * It is optional because not every path can ask (a tunnel, for example). The app always provides
   * it; whoever uses it says what happens when it is missing.
   */
  discover?(service: NetworkService): Promise<readonly NetworkTarget[]>;
  /** Un `fetch` que revisa el destino en cada salto, también después de una redirección. */
  fetch(url: string | URL, init?: RequestInit): Promise<Response>;
}

/** El registro de la app. Oculta secretos, pero el conector igual no debe escribirlos. */
export type ConnectorLog = Pick<Logger, "debug" | "info" | "warn" | "error">;

/** Lo que recibe un conector al probar una conexión o abrir una sesión. */
export interface ConnectorContext {
  /**
   * Cancela la prueba o la apertura, y nada más: una vez abierta, la sesión no depende de esta
   * señal. Cada llamado sobre la sesión trae la suya.
   */
  readonly signal: AbortSignal;
  /** Sirve mientras dure la sesión, por si el conector necesita volver a conectarse. */
  readonly network: ConnectorNetwork;
  /** Sirve mientras dure la sesión. */
  readonly log: ConnectorLog;
}

/** Lo que acompaña a cada llamado sobre una sesión. */
export interface CallOptions {
  readonly signal: AbortSignal;
}

// ── Consultas ──────────────────────────────────────────────────────────────────────────

/** Tipos que puede tener el valor de un parámetro. */
export const PARAM_TYPES = [
  "text",
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "datetime",
  "time",
] as const satisfies readonly CommonType[];

export type ParamType = (typeof PARAM_TYPES)[number];

/**
 * Un valor que acompaña a la consulta. Viaja aparte del texto, con su tipo, para que la fuente
 * lo reciba como parámetro propio. El valor va en la forma única de su tipo común.
 */
export type QueryParam = {
  [T in ParamType]: {
    /** Nombre puesto por el motor (`p1`, `p2`), no por la persona. */
    readonly name: string;
    readonly type: T;
    readonly value: CommonValue<T>;
  };
}[ParamType];

/**
 * Límites de una ejecución. Quien llama los hace cumplir de todos modos; el conector los recibe
 * para pedirle menos trabajo a la fuente cuando puede.
 *
 * Cada uno es un número finito y mayor que 0. Lo hace cumplir el contrato antes de llamar al
 * conector (`checkConnector`, ADR 0106): un `NaN`, un infinito, un 0, un negativo o algo que no
 * es un número no llega nunca al conector, en ningún método que reciba límites (`execute`,
 * `read`, `start` y `collect`; `introspect` revisa igual su `maxResources`). Lo que llega es una
 * copia congelada con solo estos cuatro.
 */
export interface ExecutionLimits {
  /**
   * Filas que se van a leer, incluida la fila de más con que se detecta el corte. El conector
   * puede dejar de producir filas después de esta cantidad, nunca antes.
   */
  readonly maxRows: number;
  /** Filas por lote, como máximo. */
  readonly maxBatchRows: number;
  /** Tiempo que queda para terminar, en milisegundos. Al cumplirse, se cancela el llamado. */
  readonly timeoutMs: number;
  /** Tope de bytes que la fuente puede leer, para las fuentes que cobran por lectura. */
  readonly maxBytesRead?: number;
}

/** Una consulta lista para la fuente: una sola sentencia de lectura. */
export interface ExecuteRequest {
  /** El texto final, con las marcas de parámetro en el estilo del dialecto. */
  readonly sql: string;
  /** Los valores, en el orden de sus marcas. */
  readonly params: readonly QueryParam[];
  readonly limits: ExecutionLimits;
}

export interface EstimateRequest {
  readonly sql: string;
  readonly params: readonly QueryParam[];
}

/** Lo que costaría una consulta, sin ejecutarla. Trae al menos uno de los dos datos. */
export interface Estimate {
  readonly bytesRead?: number;
  readonly rows?: number;
}

/** Lo que la fuente informa de una ejecución. */
export interface SourceStats {
  readonly bytesRead?: number;
}

/**
 * Un resultado que se lee por lotes. Quien lo pide siempre llama a `close`, haya leído todo, una
 * parte o nada.
 */
export interface ResultCursor {
  readonly columns: readonly ColumnInfo[];
  /**
   * El lote siguiente, con al menos una fila, o `null` cuando no quedan más. Cada fila trae un
   * valor por columna, en la forma única de su tipo. Se llama de a una vez.
   */
  next(): Promise<readonly Row[] | null>;
  /** Lo que la fuente informó hasta ahora. Queda completo cuando `next` devolvió `null`. */
  stats(): SourceStats;
  /** Suelta todo lo que el resultado tenía tomado. Llamarlo dos veces no es un error. */
  close(): Promise<void>;
}

// ── Catálogo ───────────────────────────────────────────────────────────────────────────

export const RESOURCE_KINDS = ["table", "view", "other"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** Algo de la fuente que tiene filas y columnas: una tabla, una vista, un archivo, una hoja. */
export interface CatalogResource {
  /**
   * Dónde está, de lo general a lo particular, con los nombres de la fuente:
   * `["ventas", "pedidos"]`. Cada fuente tiene la profundidad que tenga.
   */
  readonly path: readonly string[];
  readonly kind: ResourceKind;
  /** Sus columnas, si se conocen sin leer el recurso. */
  readonly columns?: readonly ColumnInfo[];
  /** El comentario que tenga en la fuente. */
  readonly description?: string;
  /** Cuántas filas tiene, más o menos, si la fuente lo dice sin contarlas. */
  readonly rowCount?: number;
}

export interface IntrospectRequest {
  /**
   * Cuántos recursos devolver como máximo. Un número finito y mayor que 0, como los límites de
   * una ejecución: lo revisa el contrato antes de llamar al conector (ADR 0106).
   */
  readonly maxResources: number;
}

export interface Catalog {
  readonly resources: readonly CatalogResource[];
  /** La fuente tiene más recursos que los devueltos. */
  readonly truncated: boolean;
}

// ── Lectura de un recurso (familias tabular y api) ─────────────────────────────────────

/** Un contenido que subió una persona, por ejemplo un archivo. */
export interface UploadedContent {
  /** El nombre con que se subió. */
  readonly name: string;
  /** Tamaño en bytes. */
  readonly size: number;
  /** El contenido, de principio a fin. Se puede pedir más de una vez. */
  stream(): AsyncIterable<Uint8Array>;
}

export interface ReadRequest<Options = FieldValues> {
  /** El recurso del catálogo que se lee. Falta cuando lo definen las opciones o lo subido. */
  readonly resource?: readonly string[];
  /**
   * Las opciones del recurso, ya validadas contra los campos del manifiesto y con sus valores
   * por defecto. Lo hace el contrato antes de llamar al conector (`checkConnector`): con
   * opciones que no calzan, `read` ni siquiera se llama.
   */
  readonly options: Options;
  /**
   * Tipos que una persona corrigió, por nombre de columna. El conector entrega esas columnas
   * con ese tipo, o falla con un error de clase `configuration` si el contenido no lo permite.
   */
  readonly typeOverrides?: Readonly<Record<string, CommonType>>;
  /** El contenido subido, cuando el manifiesto declara `resource.upload`. */
  readonly upload?: UploadedContent;
  readonly limits: ExecutionLimits;
}

// ── Trabajos que se recogen después (capacidad `async_jobs`) ───────────────────────────

/**
 * El comprobante de un trabajo lanzado. Es un dato llano y chico que se guarda entre llamados.
 * No lleva secretos, y sirve desde cualquier sesión de la misma conexión.
 */
export type JobTicket = JsonValue;

export const JOB_STATES = ["running", "done"] as const;
export type JobState = (typeof JOB_STATES)[number];

export interface CollectRequest {
  readonly limits: ExecutionLimits;
}

// ── Prueba de conexión ─────────────────────────────────────────────────────────────────

/**
 * Los pasos de una prueba de conexión, en orden. Un conector informa los que le aplican:
 * - `resolve`: encontrar el servidor por su nombre.
 * - `connect`: abrir la conexión.
 * - `authenticate`: presentar la credencial.
 * - `read`: comprobar que la credencial puede leer.
 * - `write_check`: averiguar si la credencial además puede escribir.
 *
 * Los que no le aplican no se informan: una fuente local, sin red, no tiene `resolve`, y una sin
 * credencial no tiene `authenticate`. Ningún paso es obligatorio, salvo que haya al menos uno.
 */
export const TEST_STEPS = ["resolve", "connect", "authenticate", "read", "write_check"] as const;
export type TestStep = (typeof TEST_STEPS)[number];

export const TEST_STEP_STATUSES = ["passed", "failed", "skipped"] as const;
export type TestStepStatus = (typeof TEST_STEP_STATUSES)[number];

export interface TestStepResult {
  readonly step: TestStep;
  readonly status: TestStepStatus;
  /**
   * Por qué falló, cuando falló, con el mensaje original de la fuente: el diagnóstico es para
   * quien administra la conexión.
   */
  readonly error?: SourceErrorData;
}

/**
 * Si la credencial puede escribir en la fuente. El producto solo lee, y la credencial es la
 * única garantía real de eso: por eso la prueba lo averigua y la interfaz lo advierte.
 *
 * - `detected`: se encontró al menos un permiso de escritura.
 * - `not_detected`: el conector revisó todo lo que su fuente deja revisar y no encontró ninguno.
 *   No es una garantía (una función de la fuente puede escribir), pero sí una revisión completa.
 * - `unknown`: no se pudo averiguar, o se revisó solo una parte y ahí no había ninguno. Quien
 *   mira una sola tabla, o corta en un tope, no dice `not_detected`.
 */
export const WRITE_ACCESS = ["detected", "not_detected", "unknown"] as const;
export type WriteAccess = (typeof WRITE_ACCESS)[number];

export interface TestReport {
  /** Ningún paso falló. */
  readonly ok: boolean;
  readonly steps: readonly TestStepResult[];
  readonly writeAccess: WriteAccess;
  /** La versión que informa la fuente, para mostrar. */
  readonly sourceVersion?: string;
}

/**
 * ¿Queda sin consultar una conexión que pasó su prueba? Pasa si el conector pide una credencial que
 * no escriba (`requiresReadOnlyCredential`) y la prueba no terminó confirmándolo. Una prueba que
 * falló ya dice por qué no sirve.
 */
export function refusesQueries(
  manifest: Pick<ConnectorManifest, "requiresReadOnlyCredential">,
  report: Pick<TestReport, "ok" | "writeAccess">,
): boolean {
  return (
    manifest.requiresReadOnlyCredential === true &&
    report.ok &&
    report.writeAccess !== "not_detected"
  );
}

/** Arma el diagnóstico a partir de sus pasos. */
export function testReport(
  steps: readonly TestStepResult[],
  extra: { readonly writeAccess?: WriteAccess; readonly sourceVersion?: string } = {},
): TestReport {
  return {
    ok: steps.every((step) => step.status !== "failed"),
    steps,
    writeAccess: extra.writeAccess ?? "unknown",
    ...(extra.sourceVersion === undefined ? {} : { sourceVersion: extra.sourceVersion }),
  };
}

/**
 * El resultado de un paso que falló. Solo acepta errores de la fuente: cualquier otro es una
 * falla del conector y sigue su camino.
 */
export function failedStep(step: TestStep, error: unknown): TestStepResult {
  const data = toSourceErrorData(error);
  if (data === null) throw error;
  return { step, status: "failed", error: data };
}

// ── Sesión ─────────────────────────────────────────────────────────────────────────────

/** Todos los métodos que una sesión puede tener. Cada conector tiene los que declara. */
export interface SessionMethods<Options = FieldValues> {
  /** Los recursos de la fuente con sus columnas. */
  introspect(request: IntrospectRequest, call: CallOptions): Promise<Catalog>;
  /** Cuánto costaría la consulta, sin ejecutarla. */
  estimate(request: EstimateRequest, call: CallOptions): Promise<Estimate>;
  /** Ejecuta la consulta en la fuente y entrega el resultado por lotes. */
  execute(request: ExecuteRequest, call: CallOptions): Promise<ResultCursor>;
  /** Entrega las filas de un recurso por lotes. */
  read(request: ReadRequest<Options>, call: CallOptions): Promise<ResultCursor>;
  /** Lanza la consulta en la fuente y vuelve de inmediato con su comprobante. */
  start(request: ExecuteRequest, call: CallOptions): Promise<JobTicket>;
  /** Dice si el trabajo sigue corriendo o terminó. Si falló, lanza el error de la fuente. */
  check(ticket: JobTicket, call: CallOptions): Promise<JobState>;
  /** Entrega el resultado de un trabajo terminado. */
  collect(ticket: JobTicket, request: CollectRequest, call: CallOptions): Promise<ResultCursor>;
  /** Detiene el trabajo en la fuente. Detener uno que ya terminó no es un error. */
  stop(ticket: JobTicket, call: CallOptions): Promise<void>;
}

export type SessionMethodName = keyof SessionMethods;

/** Todos los métodos que una sesión puede tener, además de `close`. */
export const SESSION_METHOD_NAMES: readonly SessionMethodName[] = [
  "introspect",
  "estimate",
  "execute",
  "read",
  "start",
  "check",
  "collect",
  "stop",
];

/** Una sesión vista por quien llama, sin saber de qué conector es. */
export interface ConnectorSession extends Partial<SessionMethods> {
  /** Cierra la sesión y suelta sus conexiones. Llamarlo dos veces no es un error. */
  close(): Promise<void>;
}

type Declares<
  M extends ConnectorManifest,
  C extends Capability,
> = C extends M["capabilities"][number] ? true : false;

type MethodNamesOf<M extends ConnectorManifest> =
  | (M extends { readonly family: "sql" } ? "execute" : "read")
  | (Declares<M, "catalog"> extends true ? "introspect" : never)
  | (Declares<M, "estimate"> extends true ? "estimate" : never)
  | (Declares<M, "async_jobs"> extends true ? "start" | "check" | "collect" | "stop" : never);

/**
 * La sesión que corresponde a un manifiesto: exactamente los métodos que declara. Así un
 * conector que declara una capacidad y no la implementa no compila.
 */
export type SessionOf<M extends ConnectorManifest> = string extends M["id"]
  ? ConnectorSession
  : Pick<SessionMethods<ResourceOptionsOf<M>>, MethodNamesOf<M>> & { close(): Promise<void> };

/** Los métodos de sesión que exige un manifiesto. */
export function sessionMethodsOf(manifest: ConnectorManifest): SessionMethodName[] {
  const names: SessionMethodName[] = [manifest.family === "sql" ? "execute" : "read"];
  const declared: readonly Capability[] = manifest.capabilities;
  if (declared.includes("catalog")) names.push("introspect");
  if (declared.includes("estimate")) names.push("estimate");
  if (declared.includes("async_jobs")) names.push("start", "check", "collect", "stop");
  return names;
}

/** Los métodos que el manifiesto promete y la sesión no tiene. Vacío si cumple. */
export function missingSessionMethods(
  manifest: ConnectorManifest,
  session: ConnectorSession,
): SessionMethodName[] {
  return sessionMethodsOf(manifest).filter((name) => typeof session[name] !== "function");
}

// ── Lo guardado y su conversión ────────────────────────────────────────────────────────

/** Convierte lo guardado con una versión a la forma de la versión siguiente. */
export type SettingsUpgrade = (
  values: Readonly<Record<string, unknown>>,
) => Record<string, unknown>;

/**
 * La conversión de cada versión de lo guardado a la siguiente: `upgrades[1]` lleva de la 1 a la
 * 2. Cada paso dice cómo cambian los datos de la conexión, las opciones de un recurso, o ambos.
 * Lo que no cambió en un paso se deja sin función.
 */
export type SettingsUpgrades = Readonly<
  Record<number, { readonly config?: SettingsUpgrade; readonly resource?: SettingsUpgrade }>
>;

// ── Conector ───────────────────────────────────────────────────────────────────────────

export interface Connector<M extends ConnectorManifest = ConnectorManifest> {
  readonly manifest: M;
  /**
   * Prueba la conexión y devuelve el diagnóstico por pasos. Un problema de la fuente no se
   * lanza: va en el paso que falló.
   */
  test(config: ConfigOf<M>, context: ConnectorContext): Promise<TestReport>;
  /** Abre una sesión. Si la fuente la rechaza, lanza un `SourceError`. */
  open(config: ConfigOf<M>, context: ConnectorContext): Promise<SessionOf<M>>;
  /**
   * Escribe un valor como texto seguro dentro de una consulta. Solo lo tienen los conectores
   * cuyo dialecto declara parámetros `inline`.
   */
  readonly literal?: (param: QueryParam) => string;
  readonly upgrades: SettingsUpgrades;
}

/**
 * Un conector cualquiera, como lo ve quien no sabe cuál es: el registro, el motor, las rutas.
 * Todo `Connector<M>` es también un `AnyConnector`. Quien lo usa así valida antes los datos de
 * la conexión contra el manifiesto y pregunta por cada método antes de llamarlo.
 */
export interface AnyConnector {
  readonly manifest: ConnectorManifest;
  test(config: FieldValues, context: ConnectorContext): Promise<TestReport>;
  open(config: FieldValues, context: ConnectorContext): Promise<ConnectorSession>;
  readonly literal?: (param: QueryParam) => string;
  readonly upgrades: SettingsUpgrades;
}

/** Lo que escribe quien hace un conector. */
export type ConnectorDefinition<M extends ConnectorManifest> = {
  readonly manifest: M;
  test(config: ConfigOf<M>, context: ConnectorContext): Promise<TestReport>;
  open(config: ConfigOf<M>, context: ConnectorContext): Promise<SessionOf<M>>;
  readonly upgrades?: SettingsUpgrades;
} & (M extends { readonly dialect: { readonly parameters: { readonly style: "inline" } } }
  ? { readonly literal: (param: QueryParam) => string }
  : { readonly literal?: never });

const UPGRADE_KEY = /^[1-9]\d*$/;

/** Problemas de un conector que el manifiesto solo no muestra. */
function definitionProblems(manifest: ConnectorManifest, definition: object): string[] {
  const problems: string[] = [];
  const read = (key: string): unknown => Reflect.get(definition, key);
  for (const method of ["test", "open"]) {
    if (typeof read(method) !== "function") problems.push(`"${method}" must be a function`);
  }
  const inline = manifest.family === "sql" && manifest.dialect.parameters.style === "inline";
  const literal = read("literal");
  if (inline && typeof literal !== "function") {
    problems.push('a dialect with inline parameters needs a "literal" function');
  }
  if (!inline && literal !== undefined) {
    problems.push('"literal" is only used by a dialect with inline parameters');
  }
  const upgrades = read("upgrades") ?? {};
  if (upgrades === null || typeof upgrades !== "object" || Array.isArray(upgrades)) {
    problems.push('"upgrades" must be an object');
    return problems;
  }
  for (let version = 1; version < manifest.settingsVersion; version += 1) {
    if (!Object.hasOwn(upgrades, version)) {
      problems.push(`missing upgrade from settings version ${version} to ${version + 1}`);
    }
  }
  for (const [key, step] of Object.entries(upgrades)) {
    if (!UPGRADE_KEY.test(key) || Number(key) >= manifest.settingsVersion) {
      problems.push(`upgrade "${key}" does not lead to any settings version`);
      continue;
    }
    if (step === null || typeof step !== "object") {
      problems.push(`upgrade "${key}" must be an object`);
      continue;
    }
    for (const part of ["config", "resource"]) {
      const convert: unknown = Reflect.get(step, part);
      if (convert !== undefined && typeof convert !== "function") {
        problems.push(`upgrade "${key}.${part}" must be a function`);
      }
    }
  }
  return problems;
}

/** Los conectores que ya pasaron por `checkConnector`. Como nadie los puede cambiar, valen. */
const CHECKED = new WeakSet<object>();

/**
 * Comprueba que lo que devolvió `open` sea una sesión con todo lo que el manifiesto promete.
 * Si no, la cierra si puede y falla: es un error del conector, no de la fuente.
 */
async function assertSession(manifest: ConnectorManifest, session: unknown): Promise<void> {
  const isObject = session !== null && typeof session === "object";
  const closes = isObject && typeof Reflect.get(session, "close") === "function";
  const missing: string[] = isObject
    ? sessionMethodsOf(manifest).filter((name) => typeof Reflect.get(session, name) !== "function")
    : [...sessionMethodsOf(manifest)];
  if (!closes) missing.push("close");
  if (missing.length === 0) return;
  if (isObject && closes) {
    try {
      await Reflect.apply(Reflect.get(session, "close"), session, []);
    } catch {
      // Lo que importa es el error de abajo: la sesión no sirve.
    }
  }
  throw new AppError(
    "internal",
    `Connector "${manifest.id}" opened a session without: ${missing.join(", ")}`,
    { details: { reason: "invalid_session", connector: manifest.id, missing } },
  );
}

/**
 * Los métodos que reciben límites, con la posición del pedido que los trae: `collect` recibe
 * primero el comprobante del trabajo. `introspect` trae su tope en `maxResources`.
 */
const LIMITED_REQUEST_AT: Readonly<Partial<Record<SessionMethodName, number>>> = {
  introspect: 0,
  execute: 0,
  read: 0,
  start: 0,
  collect: 1,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Deja en el registro un pedido que el contrato rechazó por sus límites: el conector, el método,
 * el problema de cada límite y el mensaje del error, que no repite ningún texto de quien llamó.
 *
 * El error es interno, así que quien pidió no ve su detalle, y quien llama al conector puede
 * cambiarlo por otro o no anotarlo (la API responde un error interno sin escribir nada). Por eso
 * lo anota quien lo detecta: un límite malo es una falla de la plataforma, y sin esta línea no
 * queda rastro de cuál fue ni de dónde salió.
 */
function logInvalidLimits(log: ConnectorLog, error: unknown): void {
  if (!isAppError(error) || error.details.reason !== "invalid_limits") return;
  const { connector, method, problems } = error.details;
  log.error("connector.invalid_limits", { connector, method, problems, detail: error.message });
}

/**
 * La misma sesión, con cada pedido revisado antes de llegar al conector:
 * - En `execute`, `read`, `start` y `collect`, los límites tienen que ser números finitos y
 *   mayores que 0 (`assertExecutionLimits`). El conector recibe una copia nueva con solo los
 *   límites del contrato. En `introspect`, lo mismo para `maxResources`. Vale también para un
 *   método que el manifiesto no declara: quien llama puede preguntar por el método y usarlo
 *   igual. Cada rechazo queda en el registro (`log`, el del contexto con que se abrió la
 *   sesión) antes de lanzar el error.
 * - En `read` de un conector `tabular` o `api`, las opciones se validan contra los campos del
 *   recurso y se completan con sus valores por defecto.
 *
 * Los demás métodos pasan tal cual, también los que el manifiesto no declara: que una sesión
 * traiga métodos de más lo sigue viendo quien la revise.
 */
function guardedSession(
  manifest: ConnectorManifest,
  session: ConnectorSession,
  log: ConnectorLog,
): ConnectorSession {
  const fields: readonly ConnectorField[] | undefined =
    manifest.family === "sql" ? undefined : manifest.resource.fields;
  const methods: Record<string, unknown> = {};
  for (const name of [...SESSION_METHOD_NAMES, "close"] as const) {
    const method: unknown = Reflect.get(session, name);
    if (typeof method !== "function") continue;
    const at = name === "close" ? undefined : LIMITED_REQUEST_AT[name];
    if (at === undefined) {
      methods[name] = (...args: unknown[]): unknown => Reflect.apply(method, session, args);
      continue;
    }
    methods[name] = async (...args: unknown[]): Promise<unknown> => {
      const request: unknown = args[at];
      const where = { connector: manifest.id, method: name };
      // Sin pedido no hay límites: falla igual que un pedido sin `limits`.
      const given = isRecord(request) ? request : {};
      let checked: Record<string, unknown>;
      try {
        checked =
          name === "introspect"
            ? { ...given, maxResources: assertMaxResources(given, where) }
            : { ...given, limits: assertExecutionLimits(Reflect.get(given, "limits"), where) };
      } catch (error) {
        // Solo la revisión de los límites: lo que falle después (las opciones, el conector) no
        // es un rechazo del contrato por límites y sigue su camino sin esta línea.
        logInvalidLimits(log, error);
        throw error;
      }
      if (name === "read" && fields !== undefined) {
        checked.options = assertFieldValues(fields, Reflect.get(given, "options"));
      }
      const forwarded = [...args];
      forwarded[at] = checked;
      return Reflect.apply(method, session, forwarded);
    };
  }
  // `assertSession` ya comprobó que la sesión trae `close` y cada método declarado.
  return Object.freeze(methods) as unknown as ConnectorSession;
}

/**
 * Revisa algo que dice ser un conector y lo devuelve en una forma que nadie puede cambiar. Sirve
 * también para lo que no pasó por el compilador, como un conector escrito por un tercero.
 *
 * Lo que devuelve hace cumplir cuatro promesas del contrato en cada llamado, aunque quien llama
 * o el conector se descuiden:
 * - `test` y `open` reciben los datos de la conexión validados contra los campos del
 *   manifiesto, con sus valores por defecto. Con datos que no calzan, ni siquiera se llama al
 *   conector: falla con `validation_failed` y el problema de cada campo, sin su valor.
 * - La sesión que entrega `open` tiene `close` y cada método que el manifiesto declara. Si no,
 *   se cierra y falla con un error interno.
 * - `read` recibe las opciones del recurso validadas y completadas igual que los datos de la
 *   conexión, contra `resource.fields`. Con opciones que no calzan tampoco se llama al conector.
 * - `execute`, `read`, `start` y `collect` reciben límites que son números finitos y mayores
 *   que 0, e `introspect` un `maxResources` igual. Con uno que no lo es, no se llama al
 *   conector: falla con un error interno, motivo `invalid_limits`, que nombra cada límite y su
 *   problema, y deja lo mismo en el registro del contexto (`connector.invalid_limits`), porque
 *   un error interno llega sin detalle a quien pidió (ADR 0106).
 */
export function checkConnector(definition: unknown): AnyConnector {
  if (definition === null || typeof definition !== "object") {
    throw new AppError("validation_failed", "A connector must be an object", {
      details: { reason: "invalid_connector" },
    });
  }
  // Ya revisado y congelado: revisarlo de nuevo solo lo envolvería otra vez.
  if (CHECKED.has(definition)) return definition as AnyConnector;
  const manifest = parseManifest(Reflect.get(definition, "manifest"));
  const problems = definitionProblems(manifest, definition);
  if (problems.length > 0) {
    const lines = problems.map((problem) => `  - ${problem}`).join("\n");
    throw new AppError("validation_failed", `Invalid connector "${manifest.id}":\n${lines}`, {
      details: { reason: "invalid_connector", connector: manifest.id, problems },
    });
  }
  // `definitionProblems` ya comprobó que cada pieza existe y es una función: de ahí su tipo.
  const source = definition as {
    readonly test: AnyConnector["test"];
    readonly open: AnyConnector["open"];
    readonly literal?: (param: QueryParam) => string;
    readonly upgrades?: SettingsUpgrades;
  };
  const upgrades: Record<number, SettingsUpgrades[number]> = {};
  for (const [key, step] of Object.entries(source.upgrades ?? {})) {
    upgrades[Number(key)] = Object.freeze({ ...step });
  }
  // Las funciones se toman ahora: cambiar después lo que se entregó no cambia el conector.
  const { test, open, literal } = source;
  const { fields } = manifest.config;
  const checked: AnyConnector = Object.freeze({
    manifest,
    async test(config: FieldValues, context: ConnectorContext) {
      return test.call(source, assertFieldValues(fields, config), context);
    },
    async open(config: FieldValues, context: ConnectorContext) {
      const session = await open.call(source, assertFieldValues(fields, config), context);
      await assertSession(manifest, session);
      return guardedSession(manifest, session, context.log);
    },
    ...(literal === undefined
      ? {}
      : { literal: (param: QueryParam) => literal.call(source, param) }),
    upgrades: Object.freeze(upgrades),
  });
  CHECKED.add(checked);
  return checked;
}

/**
 * Declara un conector. Revisa el manifiesto y que el conector tenga lo que el manifiesto
 * promete, y lo devuelve en una forma que nadie puede cambiar.
 */
export function defineConnector<const M extends ConnectorManifest>(
  definition: ConnectorDefinition<M>,
): Connector<M> {
  // La copia revisada tiene la misma forma que lo declarado: por eso conserva su tipo.
  return checkConnector(definition) as unknown as Connector<M>;
}
