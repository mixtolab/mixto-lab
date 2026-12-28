/**
 * Preguntarle a un modelo de datos publicado (F5a tarea 6, ADR 0246). El motor (ADR 0237) arma
 * las sentencias con los permisos de quien pide, y cada una corre por el mismo camino que
 * cualquier consulta (`runQuery`): sus límites, su turno en la conexión y su historial.
 *
 * Un dataset guardado se lee de su copia (ADR 0272), y así un modelo puede juntar tablas de
 * conexiones distintas. La pregunta entera sale de las mismas copias.
 */
import { quoteIdentifier } from "@mixto/connectors";
import { type AccessSubject, type Actor, AppError, assertCan, can } from "@mixto/core";
import { type DataModel, type DataModelAnswer, dataModelDatasetIds } from "@mixto/core/data-model";
import { connection, dataset, findActor, type QueryOrigin, workspace } from "@mixto/db";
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
} from "@mixto/query/model";
import { and, eq, isNull } from "drizzle-orm";
import { loadComparisonRules } from "./comparison-rules";
import { type DataReader, datasetAccessDecision, datasetAccessFacts } from "./data-access";
import { type DataModelDeps, datasetsOf, personTables, publishedDataModel } from "./data-models";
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

/** La copia de un dataset del modelo y la conexión de donde salió. */
interface ModelCopy {
  readonly connectionId: string;
  readonly copy: SavedCopy;
}

/** Lo que hay para responder una pregunta: siempre las mismas copias, de principio a fin. */
interface ModelSources {
  readonly datasets: ReadonlyMap<string, ModelDataset>;
  readonly subject: AccessSubject;
  /** Las copias que valen hoy, por dataset. */
  readonly copies: ReadonlyMap<string, ModelCopy>;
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
  { datasets, subject, copies }: ModelSources,
): Promise<Omit<ModelQuestionResult, "model">> {
  const { signal } = request;
  /** Las copias que leyeron las sentencias del modelo. */
  const read = new Map<string, ModelCopy>();
  /** Las que leyó un calendario de comparación, que se consulta como cualquier dataset. */
  const calendars: ModelSavedReading[] = [];

  /** Dónde corre una sentencia, y si es sobre copias, cuáles lee. */
  const placeOf = ({ location, datasets: ids }: ModelStatement): ModelPlaceTarget => {
    if (location !== COPIES) {
      // El motor dejó las copias porque una tabla no estaba ahí y empezó de nuevo en la conexión.
      read.clear();
      return { kind: "connection", connectionId: location };
    }
    const used = ids.map((id) => {
      const found = copies.get(id);
      if (found === undefined) throw new AppError("internal", "A model statement has no copy");
      read.set(id, found);
      return { id: found.copy.id, connectionId: found.connectionId };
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
  return { answer, saved };
}

/**
 * Lo que el motor necesita de cada dataset del modelo: lo publicado, su política, lo concedido a
 * quien pide y dónde se pueden leer sus filas, con la consulta de cada lugar: su copia guardada, si
 * tiene una que valga, y su conexión, salvo que su dueño haya pedido no ir a la fuente (ADR 0269).
 * Un dataset sin versión publicada, o de una conexión que se está quitando, no entra: el motor niega
 * lo que lo use y responde el resto.
 */
async function modelSources(
  deps: QueryRunDeps,
  { actor, reader }: Asker,
  workspaceId: string,
  model: DataModel,
  context: QueryContext,
  avoid: ReadonlySet<string>,
): Promise<ModelSources> {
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
  /** El estado de cada conexión, una vez: varios datasets suelen compartirla. */
  const stamps = new Map<string, Promise<string | null>>();
  const stampOf = (connectionId: string) => {
    const known =
      stamps.get(connectionId) ?? currentConnectionStamp(deps.db, { workspaceId, connectionId });
    stamps.set(connectionId, known);
    return known;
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
    const [still] = await deps.db
      .select({ id: dataset.id })
      .from(dataset)
      .innerJoin(connection, eq(connection.id, dataset.connectionId))
      .where(
        and(
          eq(dataset.id, row.id),
          eq(dataset.workspaceId, workspaceId),
          isNull(connection.deletingAt),
        ),
      );
    if (!still) continue;
    subjects.push(facts.subject);
    const { connectionId } = row;
    const template = parseTemplate(published.query, dialect);
    const state = await savedStateOf(
      deps.db,
      {
        workspaceId,
        datasetId: row.id,
        connectionId,
        versionId: published.versionId,
        context: usedContext(template, context),
        connectionStamp: () => stampOf(connectionId),
      },
      avoid,
    );
    const places: ModelPlace[] = [];
    const { store } = deps;
    if (state.kind === "copy" && store !== undefined) {
      const { copy } = state;
      copies.set(row.id, { connectionId, copy });
      places.push({
        location: COPIES,
        saved: true,
        dialect: store.dialect,
        compile: () => copyRows(copy, (name) => quoteIdentifier(store.dialect, name)),
      });
    }
    if (state.kind === "live" || !state.unavailable) {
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
    datasets.set(row.id, { definition: published.definition, policy: facts.policy, places });
  }
  // Lo concedido es de la persona: es el mismo para todos sus datasets. Ver datos sensibles se
  // pide por dataset, y el motor decide con uno solo: se toma lo más cerrado.
  const subject: AccessSubject = {
    grants: new Map(subjects.flatMap((one) => [...one.grants])),
    seesSensitive: subjects.every((one) => one.seesSensitive),
  };
  return { datasets, subject, copies };
}
