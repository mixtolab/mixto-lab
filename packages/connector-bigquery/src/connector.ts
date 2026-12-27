/**
 * El conector de la bodega: la referencia de la familia con costo por lectura. Declara su
 * manifiesto, prueba la conexión por pasos y abre sesiones. Todo lo demás (el formulario, qué
 * se guarda cifrado, los límites) sale del manifiesto o del motor.
 */
import {
  type ConnectorContext,
  defineConnector,
  failedStep,
  SourceError,
  type TestReport,
  type TestStepResult,
  testReport,
  type WriteAccess,
} from "@mixto/connectors";
import { parseCredentials, type ServiceAccountKey } from "@mixto/source-kit/service-account";
import {
  type Api,
  asRecord,
  type BigQuerySettings,
  createApi,
  createScrubber,
  createTokens,
  settingsOf,
  type Tokens,
  targetOf,
} from "./api";
import { answeredBySource } from "./errors";
import { BIGQUERY_MANIFEST } from "./manifest";
import { createBigQuerySession } from "./session";

/** Todo lo que se arma al abrir: la API lista para pedir y la ficha de acceso. */
interface Connection {
  readonly api: Api;
  readonly tokens: Tokens;
}

function projectOf(settings: BigQuerySettings, key: ServiceAccountKey): string {
  const project = settings.projectId ?? key.projectId;
  if (project === undefined) {
    throw new SourceError("configuration", "The connection has no project");
  }
  return project;
}

function connect(settings: BigQuerySettings, context: ConnectorContext): Connection {
  const key = parseCredentials(settings.credentials);
  const projectId = projectOf(settings, key);
  const scrubber = createScrubber([settings.credentials, key.privateKeyText]);
  const tokens = createTokens({
    network: context.network,
    key,
    tokenUrl: settings.tokenUrl,
    scrubber,
  });
  const api = createApi({
    network: context.network,
    apiUrl: settings.apiUrl,
    projectId,
    location: settings.location,
    tokens,
    scrubber,
  });
  return { api, tokens };
}

/** Los permisos que, de tenerlos sobre una tabla, dicen que la credencial puede escribir. */
const WRITE_PERMISSIONS = ["bigquery.tables.updateData", "bigquery.tables.delete"];

/**
 * Cuántas tablas se miran, como mucho, para decir que la credencial no puede escribir. Con más
 * tablas que estas la revisión queda a medias, y eso se dice: `unknown`, no `not_detected`.
 */
export const WRITE_CHECK_MAX_TABLES = 500;
/**
 * Cuánto dura, como mucho, la revisión de permisos. Listar y preguntar tabla por tabla son muchos
 * pedidos seguidos, y cuántos son lo decide el proyecto (también uno con miles de conjuntos de
 * datos casi vacíos). Al cumplirse este tiempo la revisión queda a medias, y eso se dice:
 * `unknown`. Sin este tope, el que cortaba era el plazo de la prueba de conexión entera, y una
 * conexión que conecta y lee salía como una prueba fallida.
 */
export const WRITE_CHECK_MAX_MS = 10_000;
/** Cuántas tablas se preguntan a la vez. */
const WRITE_CHECK_PARALLEL = 8;
/** Cuántos conjuntos de datos o tablas se piden por página al listar. */
const WRITE_CHECK_PAGE = 200;

const enc = encodeURIComponent;

type TableName = readonly [dataset: string, table: string];

/** Una lista de la API, página por página, hasta que se acaba. */
async function* listed(
  api: Api,
  path: string,
  listKey: string,
  signal: AbortSignal,
): AsyncGenerator<Readonly<Record<string, unknown>>> {
  let pageToken: string | undefined;
  do {
    const body = await api.call({
      method: "GET",
      path,
      query: { maxResults: String(WRITE_CHECK_PAGE), pageToken },
      kind: "catalog",
      signal,
    });
    const items = body[listKey];
    for (const item of Array.isArray(items) ? (items as unknown[]) : []) {
      const record = asRecord(item);
      if (record !== undefined) yield record;
    }
    const token = body.nextPageToken;
    pageToken = typeof token === "string" && token !== "" ? token : undefined;
  } while (pageToken !== undefined);
}

/**
 * Las tablas del proyecto, de todos sus conjuntos de datos, hasta `max`. `complete` dice si son
 * todas: si había más que el tope, quedaron tablas sin mirar.
 */
async function tablesOf(
  api: Api,
  signal: AbortSignal,
  max: number,
): Promise<{ tables: TableName[]; complete: boolean }> {
  const tables: TableName[] = [];
  const project = enc(api.projectId);
  for await (const dataset of listed(api, `projects/${project}/datasets`, "datasets", signal)) {
    const datasetId = asRecord(dataset.datasetReference)?.datasetId;
    if (typeof datasetId !== "string") continue;
    const path = `projects/${project}/datasets/${enc(datasetId)}/tables`;
    for await (const table of listed(api, path, "tables", signal)) {
      const tableId = asRecord(table.tableReference)?.tableId;
      if (typeof tableId !== "string") continue;
      if (tables.length >= max) return { tables, complete: false };
      tables.push([datasetId, tableId]);
    }
  }
  return { tables, complete: true };
}

/** Lo que se supo de una tabla: puede escribir, no puede, o la fuente no dejó preguntar. */
type TableAnswer = "writes" | "reads" | "unanswered";

async function askTable(api: Api, table: TableName, signal: AbortSignal): Promise<TableAnswer> {
  const [datasetId, tableId] = table;
  try {
    const answer = await api.call({
      method: "POST",
      path: `projects/${enc(api.projectId)}/datasets/${enc(datasetId)}/tables/${enc(tableId)}:testIamPermissions`,
      body: { permissions: WRITE_PERMISSIONS },
      kind: "catalog",
      signal,
    });
    const granted = Array.isArray(answer.permissions) ? answer.permissions : [];
    return granted.length > 0 ? "writes" : "reads";
  } catch (error) {
    // Una prueba cancelada no es una tabla sin respuesta: sale con el motivo de quien canceló.
    if (signal.aborted || !(error instanceof SourceError)) throw error;
    return "unanswered";
  }
}

/**
 * ¿Puede escribir? El producto solo lee y la credencial es la única garantía real de eso: la
 * prueba lo averigua para que la pantalla lo advierta. Se le pregunta a la fuente qué permisos
 * tiene la cuenta sobre cada tabla del proyecto.
 *
 * - Con una sola tabla en que pueda escribir, `detected`, y no se sigue preguntando.
 * - `not_detected` solo si se preguntó por todas y en ninguna puede: es una revisión completa
 *   (ADR 0066). Mirar una sola tabla no lo es: una cuenta que escribe en otra saldría como que no
 *   puede escribir.
 * - `unknown` si la revisión quedó a medias: hay más tablas que el tope, la fuente no dejó
 *   preguntar por alguna, no hay ninguna tabla a la que preguntar, o se acabó su tiempo
 *   (`maxMs`) antes de terminar.
 *
 * Si quien pidió la prueba la corta (`signal`), no queda a medias: sale con su motivo.
 */
async function writeAccessOf(api: Api, signal: AbortSignal, maxMs: number): Promise<WriteAccess> {
  const budget = AbortSignal.timeout(maxMs);
  // Los pedidos se cortan con lo que pase primero: quien pidió la prueba, o el tiempo de la
  // revisión.
  const within = AbortSignal.any([signal, budget]);
  try {
    const { tables, complete } = await tablesOf(api, within, WRITE_CHECK_MAX_TABLES);
    let unanswered = false;
    for (let start = 0; start < tables.length; start += WRITE_CHECK_PARALLEL) {
      const batch = tables.slice(start, start + WRITE_CHECK_PARALLEL);
      const answers = await Promise.all(batch.map((table) => askTable(api, table, within)));
      if (answers.includes("writes")) return "detected";
      if (answers.includes("unanswered")) unanswered = true;
    }
    if (tables.length === 0 || unanswered || !complete) return "unknown";
    return "not_detected";
  } catch (error) {
    // Se acabó el tiempo de la revisión, no el de quien pidió la prueba: quedó a medias.
    if (budget.aborted && !signal.aborted) return "unknown";
    throw error;
  }
}

async function testBigQuery(
  settings: BigQuerySettings,
  context: ConnectorContext,
  writeCheckMaxMs: number,
): Promise<TestReport> {
  const steps: TestStepResult[] = [];
  let connection: Connection;
  try {
    connection = connect(settings, context);
  } catch (error) {
    // Una credencial que no se puede leer se presenta mal: no llega ni a resolver.
    steps.push(failedStep("authenticate", error));
    return testReport(steps);
  }
  const { api, tokens } = connection;

  try {
    for (const url of new Set([settings.apiUrl.href, settings.tokenUrl.href])) {
      context.signal.throwIfAborted();
      await context.network.endpoint(targetOf(new URL(url)));
    }
    steps.push({ step: "resolve", status: "passed" });
  } catch (error) {
    if (context.signal.aborted) throw error;
    steps.push(failedStep("resolve", error));
    return testReport(steps);
  }

  try {
    await tokens.get(context.signal);
  } catch (error) {
    // Cancelada no es un paso que falló: sale con el motivo de quien canceló.
    if (context.signal.aborted) throw error;
    // Si la fuente contestó y fue ella quien rechazó la credencial, se llegó hasta ahí.
    const answered = answeredBySource(error);
    if (answered) steps.push({ step: "connect", status: "passed" });
    steps.push(failedStep(answered ? "authenticate" : "connect", error));
    return testReport(steps);
  }
  steps.push({ step: "connect", status: "passed" }, { step: "authenticate", status: "passed" });

  try {
    // Poder leer es poder listar los datos y poder lanzar una consulta (un ensayo, sin costo).
    await api.call({
      method: "GET",
      path: `projects/${encodeURIComponent(api.projectId)}/datasets`,
      query: { maxResults: "1" },
      kind: "catalog",
      signal: context.signal,
    });
    await api.call({
      method: "POST",
      path: `projects/${encodeURIComponent(api.projectId)}/jobs`,
      body: { configuration: { dryRun: true, query: { query: "SELECT 1", useLegacySql: false } } },
      kind: "query",
      signal: context.signal,
    });
    steps.push({ step: "read", status: "passed" });
  } catch (error) {
    if (context.signal.aborted) throw error;
    steps.push(failedStep("read", error));
    return testReport(steps);
  }

  try {
    const writeAccess = await writeAccessOf(api, context.signal, writeCheckMaxMs);
    steps.push({ step: "write_check", status: "passed" });
    return testReport(steps, { writeAccess });
  } catch (error) {
    if (context.signal.aborted) throw error;
    // No poder averiguarlo no es un fallo: la interfaz muestra que no se sabe.
    steps.push({ step: "write_check", status: "skipped" });
    return testReport(steps);
  }
}

export interface BigQueryConnectorOptions {
  /** Cuánto dura, como mucho, la revisión de permisos de la prueba. Sin él, `WRITE_CHECK_MAX_MS`. */
  readonly writeCheckMaxMs?: number;
}

export function createBigQueryConnector(options: BigQueryConnectorOptions = {}) {
  const writeCheckMaxMs = options.writeCheckMaxMs ?? WRITE_CHECK_MAX_MS;
  return defineConnector({
    manifest: BIGQUERY_MANIFEST,
    // Primera versión de lo guardado: todavía no hay nada que convertir.
    upgrades: {},

    test(config, context) {
      let settings: BigQuerySettings;
      try {
        settings = settingsOf(config);
      } catch (error) {
        // Una dirección mal escrita se informa como paso fallido, no como una falla del conector.
        return Promise.resolve(testReport([failedStep("resolve", error)]));
      }
      return testBigQuery(settings, context, writeCheckMaxMs);
    },

    async open(config, context) {
      const { api, tokens } = connect(settingsOf(config), context);
      // Se pide la ficha al abrir: una credencial mala o un servidor sin nadie fallan aquí, no
      // en la primera consulta.
      await tokens.get(context.signal);
      return createBigQuerySession(api, context.log);
    },
  });
}
