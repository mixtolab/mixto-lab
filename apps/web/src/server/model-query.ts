/**
 * Preguntarle a un modelo de datos publicado (F5a tarea 6, ADR 0246). El motor (ADR 0237) arma
 * las sentencias con los permisos de quien pide, y cada una corre por el mismo camino que
 * cualquier consulta (`runQuery`): sus límites, su turno en la conexión y su historial.
 *
 * Un dataset guardado se lee de su copia (ADR 0272), y así un modelo puede juntar tablas de
 * conexiones distintas. La pregunta entera sale de las mismas copias. Un dataset que lee de otros
 * entra por su copia, y un resumen al día con la copia de su detalle puede responder en su lugar
 * (ADR 0286).
 */
import { quoteIdentifier } from "@mixto/connectors";
import {
  type AccessSubject,
  type Actor,
  AppError,
  assertCan,
  can,
  type DataAccessPolicy,
  type DatasetDefinition,
  datasetDefinitionDocument,
  decideAccess,
} from "@mixto/core";
import { type DataModel, type DataModelAnswer, dataModelDatasetIds } from "@mixto/core/data-model";
import {
  connection,
  dataset,
  datasetCopy,
  datasetVersion,
  findActor,
  type QueryOrigin,
  workspace,
} from "@mixto/db";
import {
  compileQuery,
  parseTemplate,
  type QueryContext,
  resolveParameters,
  usedContext,
} from "@mixto/query";
import {
  answerModelQuestion,
  type ModelDataset,
  type ModelEngineInput,
  type ModelPlace,
  type ModelStatement,
  type ModelSummary,
} from "@mixto/query/model";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { loadComparisonRules } from "./comparison-rules";
import { type DataReader, datasetAccessDecision, datasetAccessFacts } from "./data-access";
import { older, runAsOf } from "./data-as-of";
import {
  connectionsOf,
  type DataModelDeps,
  datasetsOf,
  type ModelDatasetRow,
  personTables,
  publishedDataModel,
} from "./data-models";
import { chainStamp, type KnownStamps, sourcesSight } from "./dataset-chain";
import { readRuleCalendar } from "./query-compare";
import {
  currentConnectionStamp,
  type ModelPlaceTarget,
  pagePublishesModel,
  type QueryRunDeps,
  queryContextOf,
  runQuery,
  SavedCopyGone,
} from "./query-run";
import { copyRows, isLate, type SavedCopy, savedStateOf } from "./saved-copy";

export interface ModelQuestionRequest {
  modelId: string;
  /**
   * La página publicada que pregunta. Si su versión publicada declara el modelo y quien pide la
   * puede ver, no necesita `query.edit` (como con sus datasets, ADR 0183).
   */
  page?: { pageId: string };
  /** La pregunta sin el modelo: lo pone `modelId`. La revisa el motor contra el contrato. */
  question: Readonly<Record<string, unknown>>;
  origin: QueryOrigin;
  /** La persona ya aceptó que alguna sentencia lea más que el umbral de su conexión. */
  confirmRead?: { bytesRead: number | null };
  signal?: AbortSignal;
}

/**
 * En qué dialecto se escribe la consulta de un dataset: el del conector si la corre él, y si no
 * (archivos, una API), el del almacén donde quedan sus filas, como al ejecutarlo.
 */
const dialectsOf =
  (deps: Pick<QueryRunDeps, "registry" | "store">): DataModelDeps["dialectOf"] =>
  (connectorId) => {
    // Uno que lee de otros datasets se escribe en el SQL del almacén (ADR 0275).
    if (connectorId === null) return deps.store?.dialect ?? null;
    const manifest = deps.registry.get(connectorId)?.manifest;
    if (!manifest) return null;
    return manifest.family === "sql" ? manifest.dialect : (deps.store?.dialect ?? null);
  };

const notPublished = () =>
  new AppError("conflict", "The data model has no published version", {
    details: { reason: "model_not_published" },
  });

/** El lugar de todas las copias guardadas del espacio. Ninguna conexión se llama así. */
const COPIES = "saved_copies";

/**
 * La copia de un dataset del modelo, o de un resumen suyo, y las conexiones de donde salen sus datos:
 * la suya, o las de sus orígenes si lee de otros datasets. Sus límites y lo que reciben los agentes
 * se deciden con todas ellas.
 */
interface ModelCopy {
  readonly connectionIds: readonly string[];
  readonly copy: SavedCopy;
}

/** Lo que hay para responder una pregunta: siempre las mismas copias, de principio a fin. */
interface ModelSources {
  readonly datasets: ReadonlyMap<string, ModelDataset>;
  readonly subject: AccessSubject;
  /** Las copias que valen hoy, por dataset. También las de los resúmenes que se ofrecen. */
  readonly copies: ReadonlyMap<string, ModelCopy>;
  /** Los resúmenes que se ofrecen, por su dataset: su nombre y el dataset que resumen. */
  readonly summaries: ReadonlyMap<string, { readonly name: string; readonly of: string }>;
}

/** Un resumen que la respuesta leyó en lugar de su detalle (ADR 0286). */
export interface ModelSummaryUse {
  /** El dataset del resumen; vacío, con su nombre, si quien pregunta no puede verlo. */
  readonly id: string;
  readonly name: string;
  /** Las tablas del modelo por las que respondió. */
  readonly tables: readonly string[];
}

/** Lo que una respuesta leyó de copias guardadas y no de la fuente. */
export interface ModelSavedReading {
  /** De cuándo es la más vieja. */
  readonly readAt: Date;
  /** Si alguna pasó de la frescura que se espera de ella. */
  readonly late: boolean;
}

export interface ModelQuestionResult {
  readonly answer: DataModelAnswer;
  /** El modelo con que se respondió. */
  readonly model: DataModel;
  /** `null`: no se leyó ninguna copia. */
  readonly saved: ModelSavedReading | null;
  /** The oldest moment any of what was read comes from (ADR 0296). */
  readonly asOf: Date | null;
  /** Los resúmenes que se leyeron en lugar de su detalle, sin repetir. */
  readonly summaries: readonly ModelSummaryUse[];
}

/**
 * Responde una pregunta sobre lo publicado de un modelo, y devuelve el modelo con que respondió.
 * Pide `query.edit` sobre cada dataset del modelo (o llegar por una página que lo declara) y aplica
 * a quien pregunta la política de cada uno.
 */
export async function askDataModel(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: ModelQuestionRequest,
): Promise<ModelQuestionResult> {
  const current = await findActor(deps.db, { userId: actor.userId, workspaceId });
  const viaPage =
    request.page !== undefined &&
    current !== null &&
    can(current, "page.view", { type: "page", workspaceId, id: request.page.pageId }) &&
    (await pagePublishesModel(deps.db, workspaceId, request.page.pageId, request.modelId));
  if (!viaPage) assertCan(current, "query.edit", { type: "query", workspaceId });
  if (current === null) throw new AppError("forbidden", "Not allowed: query.edit");
  const published = await publishedDataModel(deps.db, {
    workspaceId,
    modelId: request.modelId,
  });
  if (published === null) throw notPublished();
  const { model } = published;
  if (!viaPage) {
    for (const id of dataModelDatasetIds(model)) {
      assertCan(current, "query.edit", { type: "query", workspaceId, id });
    }
  }
  const [settings] = await deps.db
    .select({
      currency: workspace.currency,
      locale: workspace.locale,
      formatLocale: workspace.formatLocale,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (!settings) throw new AppError("not_found", "Workspace not found");

  // Un agente recibe vacío lo sensible, aunque la persona lo vea (ADR 0271).
  const who: Asker = { actor: current, reader: request.origin === "agent" ? "agent" : "person" };
  const context = await queryContextOf(deps, current, workspaceId);
  const asking: Asking = {
    request,
    input: {
      model,
      question: { ...request.question, model: request.modelId },
      workspace: {
        currency: settings.currency,
        locale: settings.formatLocale ?? settings.locale,
        timezone: context.workspace.timezone,
        weekStart: context.workspace.weekStart,
      },
      // El mismo instante para las consultas de los datasets y para los períodos del motor.
      now: context.now,
    },
  };
  /** Las copias que se buscaron en el almacén y no estaban. */
  const gone = new Set<string>();
  /** Las de la sentencia que falló en la vuelta anterior: alguna no estaba. */
  let suspects: readonly string[] = [];
  for (;;) {
    let sources = await modelSources(deps, who, workspaceId, model, context, gone);
    const using = new Set([...sources.copies.values()].map(({ copy }) => copy.id));
    if (suspects.length > 0 && suspects.every((id) => using.has(id))) {
      // Siguen siendo las mismas: la que falta no la cambió un refresco. No se sabe cuál es, así que
      // se dejan todas: se responde con las fuentes, o se dice que faltan copias.
      for (const id of suspects) gone.add(id);
      sources = await modelSources(deps, who, workspaceId, model, context, gone);
    }
    try {
      return { ...(await askOnce(deps, who, workspaceId, asking, sources)), model };
    } catch (error) {
      // Se repite la pregunta entera, con las copias de ahora: ninguna respuesta junta dos.
      if (!(error instanceof SavedCopyGone)) throw error;
      suspects = error.copyIds;
      deps.logger.info("query.run.saved_copy_gone", { workspaceId, copyIds: suspects });
    }
  }
}

/** Quién pregunta y quién va a leer la respuesta. */
interface Asker {
  readonly actor: Actor;
  readonly reader: DataReader;
}

interface Asking {
  readonly request: ModelQuestionRequest;
  readonly input: Pick<ModelEngineInput, "model" | "question" | "workspace" | "now">;
}

/** Responde con esas fuentes y esas copias. */
async function askOnce(
  deps: QueryRunDeps,
  { actor, reader }: Asker,
  workspaceId: string,
  { request, input }: Asking,
  { datasets, subject, copies, summaries }: ModelSources,
): Promise<Omit<ModelQuestionResult, "model">> {
  const { signal } = request;
  /** Las copias que leyeron las sentencias del modelo. */
  const read = new Map<string, ModelCopy>();
  /** Las que leyó un calendario de comparación, que se consulta como cualquier dataset. */
  const calendars: ModelSavedReading[] = [];
  let asOf: Date | null = null;

  /** Dónde corre una sentencia, y si es sobre copias, cuáles lee. */
  const placeOf = ({ location, datasets: ids }: ModelStatement): ModelPlaceTarget => {
    if (location !== COPIES) {
      // El motor dejó las copias porque una tabla no estaba ahí y empezó de nuevo en la conexión.
      read.clear();
      return { kind: "connection", connectionId: location };
    }
    // Una copia cuenta una vez por cada conexión de donde salen sus datos: así valen los límites y
    // lo que reciben los agentes de todas ellas.
    const used = ids.flatMap((id) => {
      const found = copies.get(id);
      if (found === undefined) throw new AppError("internal", "A model statement has no copy");
      read.set(id, found);
      return found.connectionIds.map((connectionId) => ({ id: found.copy.id, connectionId }));
    });
    return { kind: "copies", copies: used };
  };

  const answer = await answerModelQuestion({
    ...input,
    datasets,
    subject,
    // La regla guardada del espacio, como en la comparación de un dataset (ADR 0162): el calendario
    // propio se lee con los permisos de quien pide.
    comparisonRule: async (name, range) => {
      const rules = await loadComparisonRules(deps.db, workspaceId, [name]);
      const alignment = rules.get(name)?.alignment;
      if (alignment === undefined) return null;
      if (alignment.kind === "shift") return alignment;
      const { datasetId } = alignment;
      const calendar = await readRuleCalendar(
        alignment,
        range,
        "/compare",
        async () => {
          const result = await runQuery(deps, actor, workspaceId, {
            target: { kind: "dataset", datasetId, source: "published" },
            params: {},
            origin: request.origin,
            ...(signal === undefined ? {} : { signal }),
          });
          if (result.saved !== null) calendars.push(result.saved);
          asOf = older(asOf, runAsOf(result, input.now));
          return { columns: result.columns, rows: result.rows, truncated: result.truncated };
        },
        () => datasetAccessDecision(deps.db, actor, { workspaceId, datasetId }, reader),
      );
      return { kind: "calendar", alignment: calendar };
    },
    run: async (statement) => {
      const result = await runQuery(deps, actor, workspaceId, {
        target: {
          kind: "model",
          modelId: request.modelId,
          place: placeOf(statement),
          statement: statement.query,
          access: statement.access,
          governed: statement.governed,
        },
        params: {},
        origin: request.origin,
        ...(request.page === undefined ? {} : { page: request.page }),
        ...(request.confirmRead === undefined ? {} : { confirmRead: request.confirmRead }),
        ...(signal === undefined ? {} : { signal }),
      });
      asOf = older(asOf, runAsOf(result, input.now));
      return { rows: result.rows, truncated: result.truncated };
    },
  });

  const readings = [
    ...calendars,
    ...[...read.values()].map(({ copy }) => ({
      readAt: copy.readAt,
      late: isLate(copy, input.now),
    })),
  ];
  const saved = readings.reduce<ModelSavedReading | null>(
    (all, one) => ({
      readAt: all === null || one.readAt < all.readAt ? one.readAt : all.readAt,
      late: one.late || all?.late === true,
    }),
    null,
  );
  const tablesOf = (datasetId: string) =>
    Object.entries(input.model.tables)
      .filter(([, table]) => table.datasetId === datasetId)
      .map(([name]) => name)
      .sort();
  const used = [...read.keys()].flatMap((id): ModelSummaryUse[] => {
    const summary = summaries.get(id);
    if (summary === undefined) return [];
    const visible = can(actor, "query.edit", { type: "query", workspaceId, id });
    return [
      { id: visible ? id : "", name: visible ? summary.name : "", tables: tablesOf(summary.of) },
    ];
  });
  // A statement over copies runs in the store, so its own age says nothing: the copies do. So does
  // the date a source states for its own table.
  for (const { readAt } of readings) asOf = older(asOf, readAt);
  for (const notice of answer.notices) {
    if (notice.code === "source_freshness") asOf = older(asOf, new Date(notice.at));
  }
  return { answer, saved, asOf, summaries: used };
}

/**
 * Lo que el motor necesita de cada dataset del modelo: lo publicado, su política, lo concedido a
 * quien pide y dónde se pueden leer sus filas, con la consulta de cada lugar: su copia guardada, si
 * tiene una que valga, y su conexión, salvo que su dueño haya pedido no ir a la fuente (ADR 0269).
 * Un dataset sin versión publicada, o de una conexión que se está quitando, no entra: el motor niega
 * lo que lo use y responde el resto.
 *
 * Uno que lee de otros datasets (ADR 0275) se lee solo de su copia: en vivo, su consulta tendría que
 * correr con su propia credencial, y una sentencia del modelo junta varias tablas. Quien no ve
 * enteros todos sus orígenes no recibe ninguna fila. Junto a cada copia van los resúmenes que salieron
 * de ella (ADR 0286).
 */
async function modelSources(
  deps: QueryRunDeps,
  asker: Asker,
  workspaceId: string,
  model: DataModel,
  context: QueryContext,
  avoid: ReadonlySet<string>,
): Promise<ModelSources> {
  const { actor, reader } = asker;
  const ids = dataModelDatasetIds(model);
  const found = await datasetsOf(deps.db, workspaceId, ids);
  // Publicar ya lo revisa (ADR 0239); se mira de nuevo porque el dataset pudo cambiar después.
  const dialectOf = dialectsOf(deps);
  const personal = personTables({ dialectOf }, model, found);
  if (personal.length > 0) {
    throw new AppError("validation_failed", "A dataset of the model filters by who asks", {
      details: { reason: "person_dataset", tables: personal },
    });
  }
  const datasets = new Map<string, ModelDataset>();
  const copies = new Map<string, ModelCopy>();
  const summaries = new Map<string, { name: string; of: string }>();
  const read: Reading = {
    deps,
    asker,
    workspaceId,
    context,
    avoid,
    stamps: new Map(),
    known: new Map(),
  };
  const subjects: AccessSubject[] = [];
  for (const row of found.values()) {
    const { published } = row;
    const dialect = dialectOf(row.connectorId);
    if (published === null || dialect === null) continue;
    const facts = await datasetAccessFacts(
      deps.db,
      actor,
      { workspaceId, datasetId: row.id },
      reader,
    );
    // La política se va con el dataset: si lo borraron mientras se leía, saldría vacía. Se mira
    // después de leerla (como al ejecutar un dataset).
    const connectionIds = await connectionsNow(deps, workspaceId, row);
    if (connectionIds === null) continue;
    subjects.push(facts.subject);
    const { connectionId } = row;
    const template = parseTemplate(published.query, dialect);
    const state = await stateOf(
      read,
      row.id,
      connectionId,
      published,
      usedContext(template, context),
    );
    const places: ModelPlace[] = [];
    const { store } = deps;
    let offered: ModelSummary[] = [];
    if (state.kind === "copy" && store !== undefined) {
      const { copy } = state;
      copies.set(row.id, { connectionIds, copy });
      places.push({
        location: COPIES,
        saved: true,
        dialect: store.dialect,
        compile: () => copyRows(copy, (name) => quoteIdentifier(store.dialect, name)),
      });
      const found = await summariesOf(read, row.id, copy);
      for (const one of found) {
        copies.set(one.summary.datasetId, { connectionIds, copy: one.copy });
        summaries.set(one.summary.datasetId, { name: one.name, of: row.id });
      }
      offered = found.map((one) => one.summary);
    }
    if (connectionId !== null && (state.kind === "live" || !state.unavailable)) {
      const declarations = published.definition.parameters;
      places.push({
        location: connectionId,
        saved: false,
        dialect,
        compile: (firstParameter, table) =>
          compileQuery({
            template,
            declarations,
            values: resolveParameters(declarations, model.tables[table]?.params ?? {}, context),
            context,
            dialect,
            firstParameter,
          }),
      });
    }
    // Cerrado por defecto: se ve solo si se ven enteros todos sus orígenes, directos e indirectos.
    const closed =
      connectionId === null &&
      (await sourcesSight(deps.db, actor, workspaceId, published.definition.references, reader))
        .sees !== "all";
    datasets.set(row.id, {
      definition: published.definition,
      policy: facts.policy,
      places,
      ...(closed ? { closed } : {}),
      ...(offered.length > 0 ? { summaries: offered } : {}),
    });
  }
  // Lo concedido es de la persona: es el mismo para todos sus datasets. Ver datos sensibles se
  // pide por dataset, y el motor decide con uno solo: se toma lo más cerrado.
  const subject: AccessSubject = {
    grants: new Map(subjects.flatMap((one) => [...one.grants])),
    seesSensitive: subjects.every((one) => one.seesSensitive),
  };
  return { datasets, subject, copies, summaries };
}

/** Lo que se lee una vez por pregunta, para todos sus datasets y resúmenes. */
interface Reading {
  readonly deps: QueryRunDeps;
  readonly asker: Asker;
  readonly workspaceId: string;
  readonly context: QueryContext;
  readonly avoid: ReadonlySet<string>;
  /** El estado de cada conexión, una vez: varios datasets suelen compartirla. */
  readonly stamps: Map<string, Promise<string | null>>;
  /** Lo que ya se averiguó de cada dataset de una cadena. */
  readonly known: KnownStamps;
}

/**
 * Las conexiones de donde salen hoy los datos de un dataset que sigue en el espacio, o `null` si ya no
 * está, alguno de sus orígenes tampoco, o alguna de esas conexiones se está quitando.
 */
async function connectionsNow(
  deps: QueryRunDeps,
  workspaceId: string,
  row: ModelDatasetRow,
): Promise<string[] | null> {
  const [still] = await deps.db
    .select({ id: dataset.id })
    .from(dataset)
    .where(and(eq(dataset.id, row.id), eq(dataset.workspaceId, workspaceId)));
  if (!still) return null;
  const connectionIds = await connectionsOf(deps.db, workspaceId, row);
  if (connectionIds === null || connectionIds.length === 0) return null;
  const leaving = await deps.db
    .select({ id: connection.id })
    .from(connection)
    .where(and(inArray(connection.id, connectionIds), isNotNull(connection.deletingAt)));
  return leaving.length > 0 ? null : connectionIds;
}

/** Qué hay guardado para lo publicado de un dataset: de una conexión, o de otros datasets. */
function stateOf(
  read: Reading,
  datasetId: string,
  connectionId: string | null,
  published: { versionId: string; definition: DatasetDefinition },
  context: ReturnType<typeof usedContext>,
) {
  const { deps, asker, workspaceId, avoid, stamps, known } = read;
  const stampOf = (id: string) => {
    const found =
      stamps.get(id) ?? currentConnectionStamp(deps.db, { workspaceId, connectionId: id });
    stamps.set(id, found);
    return found;
  };
  return savedStateOf(
    deps.db,
    {
      workspaceId,
      datasetId,
      connectionId,
      versionId: published.versionId,
      context,
      connectionStamp: () =>
        connectionId === null
          ? chainStamp(
              deps,
              deps.db,
              asker.actor,
              workspaceId,
              published.definition.references,
              new Set([datasetId]),
              known,
            )
          : stampOf(connectionId),
    },
    avoid,
  );
}

/** Un resumen que se ofrece, con su copia y su nombre. */
interface OfferedSummary {
  readonly summary: ModelSummary;
  readonly copy: SavedCopy;
  readonly name: string;
}

/**
 * Los resúmenes que pueden responder por un dataset leído de esta copia (ADR 0286). Cada uno tiene que
 * leer solo de él, con una copia que valga hoy y que salió de esta misma copia: así está al día con lo
 * que la pregunta lee, sin plazos. Quien pide tiene que ver entero el detalle y el resumen, y el
 * resumen tiene que tener menos filas.
 */
async function summariesOf(
  read: Reading,
  detail: string,
  detailCopy: SavedCopy,
): Promise<OfferedSummary[]> {
  const { deps, asker, workspaceId } = read;
  const { store } = deps;
  if (store === undefined) return [];
  const rows = await deps.db
    .select({
      id: dataset.id,
      name: dataset.name,
      versionId: datasetVersion.id,
      query: datasetVersion.queryText,
      definition: datasetVersion.definition,
    })
    .from(dataset)
    .innerJoin(datasetVersion, eq(datasetVersion.id, dataset.publishedVersionId))
    .where(
      and(
        eq(dataset.workspaceId, workspaceId),
        isNull(dataset.connectionId),
        sql`lower(${datasetVersion.definition} -> 'summaryOf' ->> 'datasetId') = lower(${detail})`,
      ),
    );
  const offered: OfferedSummary[] = [];
  for (const row of rows) {
    const definition = datasetDefinitionDocument.parse(row.definition).value;
    const { summaryOf, references } = definition;
    const same = (id: string) => id.toLowerCase() === detail.toLowerCase();
    // Que lea solo del detalle: sus cifras no pueden salir de otra parte.
    if (summaryOf === null || !same(summaryOf.datasetId)) continue;
    if (references.length === 0 || !references.every((one) => same(one.datasetId))) continue;
    const template = parseTemplate(row.query, store.dialect);
    const state = await stateOf(
      read,
      row.id,
      null,
      { versionId: row.versionId, definition },
      usedContext(template, read.context),
    );
    if (state.kind !== "copy") continue;
    const { copy } = state;
    const inputs = copy.inputs?.sources ?? [];
    if (
      inputs.length !== 1 ||
      !inputs.every((one) => same(one.datasetId) && one.copyId === detailCopy.id)
    ) {
      continue;
    }
    const sight = await sourcesSight(deps.db, asker.actor, workspaceId, references, asker.reader);
    if (sight.sees !== "all") continue;
    const facts = await datasetAccessFacts(
      deps.db,
      asker.actor,
      { workspaceId, datasetId: row.id },
      asker.reader,
    );
    if (!wholeFor(facts.policy, facts.subject)) continue;
    const counts = await copyRowCounts(deps, [copy.id, detailCopy.id]);
    const rows = counts.get(copy.id);
    const detailRows = counts.get(detailCopy.id);
    if (rows === undefined || detailRows === undefined || rows >= detailRows) continue;
    offered.push({
      name: row.name,
      copy,
      summary: {
        datasetId: row.id,
        summaryOf,
        columns: definition.columns,
        policy: facts.policy,
        rows,
        place: {
          location: COPIES,
          saved: true,
          dialect: store.dialect,
          compile: () => copyRows(copy, (name) => quoteIdentifier(store.dialect, name)),
        },
      },
    });
  }
  return offered;
}

/** Si una política le deja a quien pide todas las filas y columnas. */
function wholeFor(policy: DataAccessPolicy, subject: AccessSubject): boolean {
  const decision = decideAccess(policy, subject);
  return (
    decision === null ||
    (decision.rows.kind === "all" && decision.masked.length === 0 && decision.hidden.length === 0)
  );
}

/** Cuántas filas tiene cada una de esas copias. */
async function copyRowCounts(
  deps: QueryRunDeps,
  ids: readonly string[],
): Promise<Map<string, number>> {
  const rows = await deps.db
    .select({ id: datasetCopy.id, rows: datasetCopy.rowCount })
    .from(datasetCopy)
    .where(inArray(datasetCopy.id, [...ids]));
  return new Map(rows.map((row) => [row.id, row.rows]));
}
