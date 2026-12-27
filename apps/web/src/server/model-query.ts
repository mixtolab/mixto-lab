/**
 * Preguntarle a un modelo de datos publicado (F5a tarea 6, ADR 0246). El motor (ADR 0237) arma
 * las sentencias con los permisos de quien pide, y cada una corre por el mismo camino que
 * cualquier consulta (`runQuery`): sus límites, su turno en la conexión y su historial.
 */
import { type AccessSubject, type Actor, AppError, assertCan, can } from "@mixto/core";
import { type DataModel, type DataModelAnswer, dataModelDatasetIds } from "@mixto/core/data-model";
import { connection, dataset, findActor, type QueryOrigin, workspace } from "@mixto/db";
import { compileQuery, parseTemplate, type QueryContext, resolveParameters } from "@mixto/query";
import { answerModelQuestion, type ModelDataset } from "@mixto/query/model";
import { and, eq, isNull } from "drizzle-orm";
import { loadComparisonRules } from "./comparison-rules";
import { datasetAccessDecision, datasetAccessFacts } from "./data-access";
import { type DataModelDeps, datasetsOf, personTables, publishedDataModel } from "./data-models";
import { readRuleCalendar } from "./query-compare";
import { pagePublishesModel, type QueryRunDeps, queryContextOf, runQuery } from "./query-run";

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
): Promise<{ answer: DataModelAnswer; model: DataModel }> {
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

  const context = await queryContextOf(deps, current, workspaceId);
  const { datasets, subject } = await modelDatasets(deps, current, workspaceId, model, context);
  const answer = await answerModelQuestion({
    model,
    question: { ...request.question, model: request.modelId },
    datasets,
    subject,
    workspace: {
      currency: settings.currency,
      locale: settings.formatLocale ?? settings.locale,
      timezone: context.workspace.timezone,
      weekStart: context.workspace.weekStart,
    },
    // El mismo instante para las consultas de los datasets y para los períodos del motor.
    now: context.now,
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
          const result = await runQuery(deps, current, workspaceId, {
            target: { kind: "dataset", datasetId, source: "published" },
            params: {},
            origin: request.origin,
            ...(request.signal === undefined ? {} : { signal: request.signal }),
          });
          return { columns: result.columns, rows: result.rows, truncated: result.truncated };
        },
        () => datasetAccessDecision(deps.db, current, { workspaceId, datasetId }),
      );
      return { kind: "calendar", alignment: calendar };
    },
    run: async (statement) => {
      const result = await runQuery(deps, current, workspaceId, {
        target: {
          kind: "model",
          modelId: request.modelId,
          connectionId: statement.location,
          statement: statement.query,
          access: statement.access,
          governed: statement.governed,
        },
        params: {},
        origin: request.origin,
        ...(request.page === undefined ? {} : { page: request.page }),
        ...(request.confirmRead === undefined ? {} : { confirmRead: request.confirmRead }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      return { rows: result.rows, truncated: result.truncated };
    },
  });
  return { answer, model };
}

/**
 * Lo que el motor necesita de cada dataset del modelo: lo publicado, su política, lo concedido a
 * quien pide y cómo se arma su consulta. Un dataset sin versión publicada, o de una conexión que
 * se está quitando, no entra: el motor niega lo que lo use y responde el resto.
 */
async function modelDatasets(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  model: DataModel,
  context: QueryContext,
) {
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
  const subjects: AccessSubject[] = [];
  for (const row of found.values()) {
    const { published } = row;
    const dialect = dialectOf(row.connectorId);
    if (published === null || dialect === null) continue;
    const facts = await datasetAccessFacts(deps.db, actor, { workspaceId, datasetId: row.id });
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
    datasets.set(row.id, {
      definition: published.definition,
      policy: facts.policy,
      location: row.connectionId,
      dialect,
      compile: (firstParameter, table) => {
        const declarations = published.definition.parameters;
        return compileQuery({
          template: parseTemplate(published.query, dialect),
          declarations,
          values: resolveParameters(declarations, model.tables[table]?.params ?? {}, context),
          context,
          dialect,
          firstParameter,
        });
      },
    });
  }
  // Lo concedido es de la persona: es el mismo para todos sus datasets. Ver datos sensibles se
  // pide por dataset, y el motor decide con uno solo: se toma lo más cerrado.
  const subject: AccessSubject = {
    grants: new Map(subjects.flatMap((one) => [...one.grants])),
    seesSensitive: subjects.every((one) => one.seesSensitive),
  };
  return { datasets, subject };
}
