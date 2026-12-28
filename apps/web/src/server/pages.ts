/**
 * El servicio de páginas (ADR 0159). Una página tiene versiones inmutables; cada guardado agrega
 * una, y `published_version_id` dice cuál ve quien puede ver la página. El borrador es la última
 * versión mientras no sea la publicada.
 *
 * - Lo que se guarda pasa `validatePage`: una página que no valida no entra.
 * - Una referencia rota (dataset, columna, grupo, página, tipo no instalado) se guarda y no se
 *   publica. Publicar, que también es volver a una versión, revisa todo de nuevo contra lo que hay
 *   hoy: revisa sin transacción y publica solo si, con los candados tomados, nada de lo que leyó
 *   cambió.
 * - Todo lo que cambia una página toma el candado de su fila: publicar, volver y guardar a la vez
 *   quedan en fila.
 * - `page.view` lee la publicada y nada más; borradores, versiones y cambios piden `page.edit`.
 */

import { isDeepStrictEqual } from "node:util";
import { hasControlCharacters } from "@mixto/connectors";
import {
  type Actor,
  AppError,
  assertCan,
  can,
  type DatasetDefinition,
  datasetDefinitionDocument,
  finishProblems,
  isAppError,
  isUuid,
  normalizeDatasetFolder,
  PAGE_FOLDER_MAX_LENGTH,
  PAGE_NOTE_MAX_LENGTH,
  PAGE_SLUG_MAX_LENGTH,
  PAGE_SLUG_PATTERN,
  PAGE_TITLE_NAME_MAX_LENGTH,
  type Page,
  type PageProblem,
  pageComparisonRuleNames,
  pageDatasetsInUse,
  pageDocument,
  validatePage,
} from "@mixto/core";
import { dataModelDatasetIds } from "@mixto/core/data-model";
import {
  type Database,
  type DatabaseExecutor,
  dataset,
  datasetVersion,
  findActor,
  group,
  page,
  pageVersion,
  recordAudit,
  user,
  workspace,
} from "@mixto/db";
import { validatePageWidgets, type WidgetRegistry } from "@mixto/widgets";
import { and, asc, desc, eq, inArray, isNotNull, isNull, max, or, sql } from "drizzle-orm";
import { numberedSlug } from "@/lib/page-editor/document";
import { calendarRuleNames, loadComparisonRules, versionNamesRule } from "./comparison-rules";
import { publishedDataModels } from "./data-models";
import type { DatasetUsageProvider } from "./datasets";
import { isUniqueViolation } from "./db-errors";
import {
  assembleReferences,
  checkPageOutline,
  type PageFacts,
  type PageReferenceProblem,
  widgetDataTasks,
} from "./page-references";
import type { ShapeRunner } from "./shape-runner";

/** Tope de cada lista: las páginas de un espacio y las versiones de una página. */
export const PAGE_LIST_LIMIT = 500;
export const PAGE_VERSION_LIST_LIMIT = 500;

export interface PageDeps {
  db: Database;
  /** Los tipos de widget instalados. Uno que no está no deja publicar. */
  widgets: WidgetRegistry;
  /**
   * Quien revisa los datos de los widgets: el grupo de hilos de las formas (ADR 0177). De él, las
   * páginas solo usan la revisión, que no recibe filas.
   */
  reviewer: Pick<ShapeRunner, "review">;
}

export interface PageTarget {
  workspaceId: string;
  pageId: string;
}

/**
 * La señal de la petición (ADR 0175): si quien pide se va, la revisión suelta su lugar en el grupo
 * de hilos y la llamada falla con `cancelled` sin guardar ni publicar nada.
 */
export interface Cancellable {
  signal?: AbortSignal | undefined;
}

export interface PageVersionSummary {
  id: string;
  number: number;
  schemaVersion: number;
  note: string | null;
  author: { id: string; name: string } | null;
  createdAt: Date;
  published: boolean;
}

export interface PageSummary {
  id: string;
  name: string;
  slug: string;
  folder: string | null;
  published: { versionId: string; number: number } | null;
  /** El número de la última versión guardada. null para quien no edita páginas. */
  latestNumber: number | null;
}

/** Qué le falta a un documento para poder publicarse, y los avisos que no lo impiden. */
export interface PageCheck {
  publishable: boolean;
  problems: readonly PageReferenceProblem[];
  warnings: readonly PageProblem[];
}

export type PageDocumentContent = Record<string, unknown>;

type PageRow = typeof page.$inferSelect;
type VersionRow = typeof pageVersion.$inferSelect;

const notFound = () => new AppError("not_found", "Page not found");
const versionNotFound = () => new AppError("not_found", "Page version not found");

function invalidField(field: string, problem: string): AppError {
  return new AppError("validation_failed", "The page is not valid", {
    details: { reason: "invalid_fields", problems: [{ field, problem }] },
  });
}

// ── Permisos y búsqueda ────────────────────────────────────────────────────────────────

/** Vuelve a leer a quien pide y comprueba su permiso sobre las páginas. */
async function assertPage(
  db: DatabaseExecutor,
  actor: Actor,
  permission: "page.view" | "page.edit",
  workspaceId: string,
  pageId?: string,
): Promise<Actor> {
  const current = await findActor(db, { userId: actor.userId, workspaceId: actor.workspaceId });
  assertCan(current, permission, {
    type: "page",
    workspaceId,
    ...(pageId === undefined ? {} : { id: pageId }),
  });
  if (current === null) throw new AppError("forbidden", `Not allowed: ${permission}`);
  return current;
}

const canEdit = (actor: Actor, workspaceId: string) =>
  can(actor, "page.edit", { type: "page", workspaceId });

/**
 * Los datasets que declara una versión: lo que se guarda en `page_version.dataset_ids`, la columna
 * por la que el motor deja correr un dataset a quien solo ve la página publicada (ADR 0183).
 */
export function declaredDatasetIds(doc: Page): string[] {
  return [...new Set(Object.values(doc.datasets).map((d) => d.id.toLowerCase()))];
}

/**
 * Declarar un dataset en una página, o publicar una versión que lo declara, es darle sus datos a
 * quien vea la página (ADR 0183, punto 3). Por eso pide que quien lo hace pueda leer ese dataset hoy
 * (`query.edit` sobre él, lo mismo que el motor le pide para correrlo): sin esto, alguien con
 * `page.edit` y sin `query.edit` leería cualquier dataset publicado armando una página que lo
 * declare. `current` es quien pide, recién leído de la base.
 */
function assertReadsDatasets(current: Actor, workspaceId: string, ids: readonly string[]): void {
  for (const id of ids) assertCan(current, "query.edit", { type: "query", workspaceId, id });
}

const declaredModelIds = (doc: Page): string[] =>
  Object.values(doc.models).map((m) => m.id.toLowerCase());

/**
 * Lo mismo que con los datasets, para los modelos (ADR 0246): declarar uno es dar sus cifras a quien
 * vea la página, así que quien lo hace tiene que poder leer hoy cada dataset de lo publicado. Uno
 * que no existe o no está publicado no abre nada: publicar la página lo rechaza.
 */
async function assertReadsModels(
  db: DatabaseExecutor,
  current: Actor,
  workspaceId: string,
  doc: Page,
): Promise<void> {
  const models = await publishedDataModels(db, workspaceId, declaredModelIds(doc));
  for (const model of models.values()) {
    if (model) assertReadsDatasets(current, workspaceId, dataModelDatasetIds(model));
  }
}

/**
 * La página del espacio; una borrada no existe (ADR 0252). Con `lock`, su fila queda tomada hasta
 * el fin de la transacción.
 */
async function findRow(db: DatabaseExecutor, target: PageTarget, lock = false): Promise<PageRow> {
  if (!isUuid(target.pageId)) throw notFound();
  const where = and(
    eq(page.id, target.pageId),
    eq(page.workspaceId, target.workspaceId),
    isNull(page.deletedAt),
  );
  const [row] = lock
    ? await db.select().from(page).where(where).for("update")
    : await db.select().from(page).where(where);
  if (!row) throw notFound();
  return row;
}

async function versionRow(
  db: DatabaseExecutor,
  pageId: string,
  versionId: string,
): Promise<VersionRow> {
  if (!isUuid(versionId)) throw versionNotFound();
  const [row] = await db
    .select()
    .from(pageVersion)
    .where(and(eq(pageVersion.pageId, pageId), eq(pageVersion.id, versionId)));
  if (!row) throw versionNotFound();
  return row;
}

async function latestNumberOf(db: DatabaseExecutor, pageId: string): Promise<number> {
  const [row] = await db
    .select({ number: max(pageVersion.number) })
    .from(pageVersion)
    .where(eq(pageVersion.pageId, pageId));
  return row?.number ?? 0;
}

/** El documento guardado, en la versión de esquema de hoy. Uno más nuevo que la app se rechaza. */
function readDocument(raw: unknown): PageDocumentContent {
  return pageDocument.serialize(pageDocument.parse(raw).value);
}

// ── Textos de la ficha ─────────────────────────────────────────────────────────────────

/** Medio par sustituto: valida como texto y Postgres no lo guarda. */
const LONE_SURROGATE = /\p{Surrogate}/u;

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") throw invalidField("name", "required");
  if (trimmed.length > PAGE_TITLE_NAME_MAX_LENGTH) throw invalidField("name", "too_long");
  if (hasControlCharacters(trimmed) || LONE_SURROGATE.test(trimmed)) {
    throw invalidField("name", "invalid_characters");
  }
  return trimmed;
}

function cleanSlug(slug: string): string {
  if (slug.length > PAGE_SLUG_MAX_LENGTH) throw invalidField("slug", "too_long");
  if (!PAGE_SLUG_PATTERN.test(slug)) throw invalidField("slug", "invalid");
  return slug;
}

function cleanFolder(value: string | null | undefined): string | null {
  const folder = normalizeDatasetFolder(value ?? null);
  if (folder === undefined || (folder !== null && LONE_SURROGATE.test(folder))) {
    throw invalidField("folder", "invalid");
  }
  if (folder !== null && folder.length > PAGE_FOLDER_MAX_LENGTH) {
    throw invalidField("folder", "too_long");
  }
  return folder;
}

function cleanNote(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return null;
  if (trimmed.length > PAGE_NOTE_MAX_LENGTH) throw invalidField("note", "too_long");
  if (trimmed.includes("\u0000") || LONE_SURROGATE.test(trimmed)) {
    throw invalidField("note", "invalid_characters");
  }
  return trimmed;
}

// ── Revisar un documento ───────────────────────────────────────────────────────────────

/**
 * Lee de la base lo que la página nombra. Con `lock` (al publicar), toma sus reglas de comparación
 * y después los datasets (los calendarios incluidos) con `for share`, en orden de id: publicar o borrar uno de ellos toma su fila con `for update`, así que
 * espera a que la publicación termine, y entonces ya la ve entre los usos.
 */
async function loadFacts(
  db: DatabaseExecutor,
  workspaceId: string,
  doc: Page,
  self: string | null,
  lock: boolean,
): Promise<PageFacts> {
  const datasets = new Map<string, { published: DatasetDefinition | null }>();
  // Primero las reglas: de ellas salen los calendarios, que también son datasets en uso.
  const comparisonRules = await loadComparisonRules(
    db,
    workspaceId,
    pageComparisonRuleNames(doc),
    lock,
  );
  const datasetIds = [
    ...new Set(pageDatasetsInUse(doc, comparisonRules).map((id) => id.toLowerCase())),
  ];
  if (datasetIds.length > 0) {
    const query = db
      .select({ id: dataset.id, publishedVersionId: dataset.publishedVersionId })
      .from(dataset)
      .where(and(eq(dataset.workspaceId, workspaceId), inArray(dataset.id, datasetIds)))
      .orderBy(asc(dataset.id));
    const rows = lock ? await query.for("share") : await query;
    const versionIds = rows.flatMap((r) =>
      r.publishedVersionId === null ? [] : [r.publishedVersionId],
    );
    const versions =
      versionIds.length === 0
        ? []
        : await db
            .select({ id: datasetVersion.id, definition: datasetVersion.definition })
            .from(datasetVersion)
            .where(inArray(datasetVersion.id, versionIds));
    const definitions = new Map(versions.map((v) => [v.id, v.definition]));
    for (const row of rows) {
      const raw = definitions.get(row.publishedVersionId ?? "");
      datasets.set(row.id, {
        published: raw === undefined ? null : datasetDefinitionDocument.parse(raw).value,
      });
    }
  }

  const models = new Map(
    [...(await publishedDataModels(db, workspaceId, declaredModelIds(doc), lock))].map(
      ([id, published]) => [id, { published }] as const,
    ),
  );

  const groupIds = new Set<string>();
  const pageIds = new Set<string>();
  for (const widget of doc.widgets) {
    for (const condition of widget.visibleWhen ?? []) {
      if (condition.kind === "group") {
        for (const id of condition.groups) groupIds.add(id.toLowerCase());
      }
    }
    for (const action of widget.interactions ?? []) {
      if (action.action === "open_page") pageIds.add(action.page.toLowerCase());
    }
  }
  const groups =
    groupIds.size === 0
      ? []
      : await db
          .select({ id: group.id })
          .from(group)
          .where(and(eq(group.workspaceId, workspaceId), inArray(group.id, [...groupIds])));
  const targets =
    pageIds.size === 0
      ? []
      : await db
          .select({ id: page.id, document: pageVersion.document })
          .from(page)
          .leftJoin(pageVersion, eq(pageVersion.id, page.publishedVersionId))
          .where(
            and(
              eq(page.workspaceId, workspaceId),
              isNull(page.deletedAt),
              inArray(page.id, [...pageIds]),
            ),
          );
  const pages = new Map(
    targets.map((t) => [
      t.id,
      {
        variables:
          t.document === null
            ? null
            : new Set(Object.keys(pageDocument.parse(t.document).value.variables)),
      },
    ]),
  );
  // Una página que navega a sí misma pasa valores a las variables del documento que se revisa.
  if (self !== null && pageIds.has(self)) {
    pages.set(self, { variables: new Set(Object.keys(doc.variables)) });
  }
  const [settings] = await db
    .select({
      locale: workspace.locale,
      timezone: workspace.timezone,
      currency: workspace.currency,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId));
  if (settings === undefined) throw new AppError("not_found", "The workspace does not exist");
  return {
    datasets,
    models,
    groups: new Set(groups.map((g) => g.id)),
    pages,
    comparisonRules,
    settings,
  };
}

/** Los ids que el documento escribe pueden venir en mayúsculas; la base los da en minúsculas. */
function lowerIds(doc: Page): Page {
  return {
    ...doc,
    datasets: Object.fromEntries(
      Object.entries(doc.datasets).map(([alias, d]) => [alias, { id: d.id.toLowerCase() }]),
    ),
    models: Object.fromEntries(
      Object.entries(doc.models).map(([alias, m]) => [alias, { id: m.id.toLowerCase() }]),
    ),
    widgets: doc.widgets.map((w) => ({
      ...w,
      ...(w.visibleWhen
        ? {
            visibleWhen: w.visibleWhen.map((c) =>
              c.kind === "group" ? { ...c, groups: c.groups.map((g) => g.toLowerCase()) } : c,
            ),
          }
        : {}),
      ...(w.interactions
        ? {
            interactions: w.interactions.map((a) =>
              a.action === "open_page" ? { ...a, page: a.page.toLowerCase() } : a,
            ),
          }
        : {}),
    })),
  };
}

type Invalid = { valid: false; problems: readonly PageProblem[] };
type Review = Invalid | ({ valid: true } & Reviewed);
interface Reviewed {
  doc: Page;
  /** Lo que se leyó de la base para revisar: publicar comprueba que siga igual. */
  facts: PageFacts;
  check: PageCheck;
}

/**
 * `validatePage`, los tipos de widget (`validatePageWidgets`) y las referencias, juntos. Lee la base
 * sin candados y espera un hilo (ADR 0177): se llama fuera de toda transacción.
 */
/**
 * Cómo revisa cada operación. `saving`: crear y guardar no se niegan si el grupo de hilos no tiene
 * lugar o el hilo no arranca (ADR 0159, punto 2): dejan `review_incomplete` y guardan, y publicar
 * exige la revisión completa. Validar y publicar responden el error del grupo.
 */
interface ReviewMode extends Cancellable {
  saving: boolean;
}

async function review(
  deps: PageDeps,
  actor: Actor,
  workspaceId: string,
  raw: unknown,
  self: string | null,
  mode: ReviewMode,
): Promise<Review> {
  const base = validatePage(raw);
  if (!base.ok) return { valid: false, problems: base.problems };
  const widgets = validatePageWidgets(raw, deps.widgets);
  const doc = lowerIds(base.page);
  const facts = await loadFacts(deps.db, workspaceId, doc, self, false);
  // Primero sobre el documento como llegó, así las rutas son las suyas. Si está bien y algún
  // widget se convierte, se mira también la página convertida, que es la que se va a dibujar.
  let references = await referencesOf(deps, actor, doc, facts, mode);
  if (references.length === 0 && widgets.ok && widgets.upgradedWidgets.length > 0) {
    references = await referencesOf(deps, actor, lowerIds(widgets.page), facts, mode);
  }
  const problems = finishProblems([...(widgets.ok ? [] : widgets.problems), ...references]);
  return {
    valid: true,
    doc,
    facts,
    check: { publishable: problems.length === 0, problems, warnings: base.warnings },
  };
}

/**
 * Lo que el grupo de hilos responde cuando no puede revisar ahora: no tiene lugar (`rate_limited`,
 * con la razón del grupo) o el hilo no arranca o se cae (`shape_worker_failed`). No es un error del
 * documento: al guardar queda como `review_incomplete`.
 */
function unavailableCause(error: unknown): string | null {
  if (!isAppError(error)) return null;
  const reason = typeof error.details.reason === "string" ? error.details.reason : null;
  if (error.code === "rate_limited") return reason ?? "rate_limited";
  if (error.code === "internal" && reason === "shape_worker_failed") return reason;
  return null;
}

/**
 * Las referencias de una página. Los datos de sus widgets se revisan en el grupo de hilos de las
 * formas, repartido por persona: el proceso sigue atendiendo mientras tanto. Si la revisión no
 * termina, la página no se puede publicar.
 */
async function referencesOf(
  deps: PageDeps,
  actor: Actor,
  doc: Page,
  facts: PageFacts,
  { signal, saving }: ReviewMode,
): Promise<PageReferenceProblem[]> {
  const outline = checkPageOutline(doc, facts);
  const tasks = widgetDataTasks(doc, deps.widgets);
  if (tasks.length === 0) return assembleReferences(outline, new Map());
  const incomplete = (params: PageReferenceProblem["params"]) => [
    ...assembleReferences(outline, new Map()),
    { path: "/widgets", reason: "review_incomplete", params },
  ];
  let reviewed: Awaited<ReturnType<PageDeps["reviewer"]["review"]>>;
  try {
    reviewed = await deps.reviewer.review(
      { kind: "review", page: doc, facts, widgets: tasks },
      actor.userId,
      signal,
    );
  } catch (error) {
    // Un corte de quien pide (`cancelled`) no es falta de lugar: sigue su curso y no guarda.
    const cause = unavailableCause(error);
    if (!saving || cause === null) throw error;
    return incomplete({ limit: "unavailable", cause });
  }
  if (reviewed.ok) return assembleReferences(outline, reviewed.widgets);
  const { limit, max } = reviewed;
  return incomplete({ limit, max });
}

function assertValid(result: Review): asserts result is Extract<Review, { valid: true }> {
  if (result.valid) return;
  throw new AppError("validation_failed", "The page document is not valid", {
    details: { reason: "invalid_page", problems: result.problems },
  });
}

/** Revisa un documento sin guardarlo. */
export async function validatePageDraft(
  deps: PageDeps,
  actor: Actor,
  input: { workspaceId: string; pageId?: string; document: unknown } & Cancellable,
): Promise<PageCheck & { valid: boolean }> {
  await assertPage(deps.db, actor, "page.edit", input.workspaceId, input.pageId);
  if (input.pageId !== undefined) {
    await findRow(deps.db, { workspaceId: input.workspaceId, pageId: input.pageId });
  }
  const result = await review(
    deps,
    actor,
    input.workspaceId,
    input.document,
    input.pageId?.toLowerCase() ?? null,
    { signal: input.signal, saving: false },
  );
  return result.valid
    ? { valid: true, ...result.check }
    : { valid: false, publishable: false, problems: result.problems, warnings: [] };
}

// ── Leer ───────────────────────────────────────────────────────────────────────────────

async function summaries(
  db: DatabaseExecutor,
  rows: readonly PageRow[],
  editor: boolean,
): Promise<PageSummary[]> {
  if (rows.length === 0) return [];
  const publishedIds = rows.flatMap((r) =>
    r.publishedVersionId === null ? [] : [r.publishedVersionId],
  );
  const published = new Map(
    publishedIds.length === 0
      ? []
      : (
          await db
            .select({ id: pageVersion.id, number: pageVersion.number })
            .from(pageVersion)
            .where(inArray(pageVersion.id, publishedIds))
        ).map((v) => [v.id, v.number]),
  );
  const latest = new Map(
    !editor
      ? []
      : (
          await db
            .select({ pageId: pageVersion.pageId, number: max(pageVersion.number) })
            .from(pageVersion)
            .where(
              inArray(
                pageVersion.pageId,
                rows.map((r) => r.id),
              ),
            )
            .groupBy(pageVersion.pageId)
        ).map((v) => [v.pageId, v.number]),
  );
  return rows.map((r) => {
    const number = published.get(r.publishedVersionId ?? "");
    return {
      id: r.id,
      name: r.name,
      slug: r.slug,
      folder: r.folder,
      published:
        r.publishedVersionId === null || number === undefined
          ? null
          : { versionId: r.publishedVersionId, number },
      latestNumber: latest.get(r.id) ?? null,
    };
  });
}

/** Las páginas que la persona ve, en el orden de la lista. */
function pageRows(db: DatabaseExecutor, workspaceId: string, editor: boolean) {
  return db
    .select()
    .from(page)
    .where(
      and(
        eq(page.workspaceId, workspaceId),
        isNull(page.deletedAt),
        editor ? undefined : isNotNull(page.publishedVersionId),
      ),
    )
    .orderBy(asc(sql`coalesce(lower(${page.folder}), '')`), asc(sql`lower(${page.name})`), page.id);
}

/** Las páginas del espacio. Quien no edita páginas ve solo las publicadas. */
export async function listPages(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<PageSummary[]> {
  const current = await assertPage(deps.db, actor, "page.view", workspaceId);
  const editor = canEdit(current, workspaceId);
  const rows = await pageRows(deps.db, workspaceId, editor).limit(PAGE_LIST_LIMIT);
  return summaries(deps.db, rows, editor);
}

/**
 * Busca entre todas las páginas que la persona ve, por su nombre y su carpeta. El tope se aplica
 * después de buscar, y `total` cuenta todas las que cumplen.
 */
export async function findPages(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  workspaceId: string,
  wanted: { matches: (texts: readonly (string | null)[]) => boolean; limit: number },
): Promise<{ pages: PageSummary[]; total: number }> {
  const current = await assertPage(deps.db, actor, "page.view", workspaceId);
  const editor = canEdit(current, workspaceId);
  const all = await pageRows(deps.db, workspaceId, editor);
  const found = all.filter((p) => wanted.matches([p.name, p.folder]));
  const pages = await summaries(deps.db, found.slice(0, wanted.limit), editor);
  return { pages, total: found.length };
}

/**
 * Una página con su documento publicado. Para quien no edita páginas, una sin publicar no existe.
 * Todo sale de una sola foto de la base: la ficha y el documento son de la misma publicación.
 */
export async function getPage(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget,
): Promise<PageSummary & { document: PageDocumentContent | null }> {
  const current = await assertPage(deps.db, actor, "page.view", target.workspaceId, target.pageId);
  const editor = canEdit(current, target.workspaceId);
  return deps.db.transaction(
    async (tx) => {
      const row = await findRow(tx, target);
      if (row.publishedVersionId === null && !editor) throw notFound();
      const [summary] = await summaries(tx, [row], editor);
      if (!summary) throw notFound();
      const document =
        row.publishedVersionId === null
          ? null
          : readDocument((await versionRow(tx, row.id, row.publishedVersionId)).document);
      return { ...summary, document };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

async function versionSummaries(
  db: DatabaseExecutor,
  rows: readonly Omit<VersionRow, "document" | "datasetIds">[],
  publishedVersionId: string | null,
): Promise<PageVersionSummary[]> {
  const ids = [...new Set(rows.flatMap((r) => (r.authorId === null ? [] : [r.authorId])))];
  const authors = new Map(
    ids.length === 0
      ? []
      : (
          await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids))
        ).map((a) => [a.id, a]),
  );
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    schemaVersion: r.schemaVersion,
    note: r.note,
    author: authors.get(r.authorId ?? "") ?? null,
    createdAt: r.createdAt,
    published: r.id === publishedVersionId,
  }));
}

async function versionSummary(
  db: DatabaseExecutor,
  row: VersionRow,
  publishedVersionId: string | null,
): Promise<PageVersionSummary> {
  const [summary] = await versionSummaries(db, [row], publishedVersionId);
  if (!summary) throw versionNotFound();
  return summary;
}

/** Las versiones de una página, de la más nueva a la más vieja, hasta el tope de la lista. */
export async function listPageVersions(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget,
): Promise<PageVersionSummary[]> {
  await assertPage(deps.db, actor, "page.edit", target.workspaceId, target.pageId);
  const row = await findRow(deps.db, target);
  const rows = await deps.db
    .select({
      id: pageVersion.id,
      workspaceId: pageVersion.workspaceId,
      pageId: pageVersion.pageId,
      number: pageVersion.number,
      schemaVersion: pageVersion.schemaVersion,
      authorId: pageVersion.authorId,
      note: pageVersion.note,
      createdAt: pageVersion.createdAt,
    })
    .from(pageVersion)
    .where(eq(pageVersion.pageId, row.id))
    .orderBy(desc(pageVersion.number))
    .limit(PAGE_VERSION_LIST_LIMIT);
  return versionSummaries(deps.db, rows, row.publishedVersionId);
}

export async function getPageVersion(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget & { versionId: string },
): Promise<PageVersionSummary & { document: PageDocumentContent }> {
  await assertPage(deps.db, actor, "page.edit", target.workspaceId, target.pageId);
  const row = await findRow(deps.db, target);
  const version = await versionRow(deps.db, row.id, target.versionId);
  return {
    ...(await versionSummary(deps.db, version, row.publishedVersionId)),
    document: readDocument(version.document),
  };
}

// ── Guardar ────────────────────────────────────────────────────────────────────────────

async function insertVersion(
  tx: DatabaseExecutor,
  actor: Actor,
  row: PageRow,
  number: number,
  raw: unknown,
  doc: Page,
  note: string | null,
): Promise<VersionRow> {
  // El documento se guarda como llegó, en su versión de esquema; se convierte al leerlo. Ya pasó
  // `validatePage`: es un objeto con su `schemaVersion`.
  const document = raw as PageDocumentContent;
  const [version] = await tx
    .insert(pageVersion)
    .values({
      workspaceId: row.workspaceId,
      pageId: row.id,
      number,
      schemaVersion: Number(document.schemaVersion),
      document,
      datasetIds: declaredDatasetIds(doc),
      authorId: actor.userId,
      note,
    })
    .returning();
  if (!version) throw new AppError("internal", "The version was not saved");
  return version;
}

export interface NewPage extends Cancellable {
  workspaceId: string;
  name: string;
  slug: string;
  folder?: string | null | undefined;
  document: unknown;
  note?: string | null | undefined;
}

export interface SavedPageVersion {
  version: PageVersionSummary;
  check: PageCheck;
}

/** Crea una página con su primera versión, sin publicar. */
export async function createPage(
  deps: PageDeps,
  actor: Actor,
  input: NewPage,
): Promise<SavedPageVersion & { page: PageSummary }> {
  const name = cleanName(input.name);
  const slug = cleanSlug(input.slug);
  const folder = cleanFolder(input.folder);
  const note = cleanNote(input.note);
  await assertPage(deps.db, actor, "page.edit", input.workspaceId);
  // Antes de la transacción: la revisión espera un hilo. Lo que dice es un aviso (una página con
  // referencias rotas se guarda); publicar revisa de nuevo.
  const result = await review(deps, actor, input.workspaceId, input.document, null, {
    signal: input.signal,
    saving: true,
  });
  assertValid(result);
  try {
    return await deps.db.transaction(async (tx) => {
      const current = await assertPage(tx, actor, "page.edit", input.workspaceId);
      // Declarar un dataset es darle sus datos a quien vea la página (ADR 0183, punto 3).
      assertReadsDatasets(current, input.workspaceId, declaredDatasetIds(result.doc));
      await assertReadsModels(tx, current, input.workspaceId, result.doc);
      const [row] = await tx
        .insert(page)
        .values({
          workspaceId: input.workspaceId,
          name,
          slug,
          folder,
          createdBy: actor.userId,
        })
        .returning();
      if (!row) throw new AppError("internal", "The page was not saved");
      const version = await insertVersion(tx, actor, row, 1, input.document, result.doc, note);
      await recordAudit(tx, {
        workspaceId: row.workspaceId,
        actorId: actor.userId,
        action: "page.created",
        entityType: "page",
        entityId: row.id,
        after: { name, slug, folder, versionId: version.id },
      });
      return {
        page: { id: row.id, name, slug, folder, published: null, latestNumber: 1 },
        version: await versionSummary(tx, version, null),
        check: result.check,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error, "page_workspace_slug_unique")) {
      throw new AppError("conflict", "Another page already uses that address", {
        details: { reason: "slug_taken" },
      });
    }
    throw error;
  }
}

export interface PageVersionInput extends PageTarget, Cancellable {
  document: unknown;
  note?: string | null | undefined;
  /** El número de la última versión que vio quien guarda. Si ya hay una más nueva, se rechaza. */
  baseNumber: number;
}

/** Que nadie haya guardado después de la versión que vio quien guarda. Devuelve la última. */
async function assertBase(db: DatabaseExecutor, pageId: string, base: number): Promise<number> {
  const latest = await latestNumberOf(db, pageId);
  if (base !== latest) {
    throw new AppError("conflict", "The page changed since it was loaded", {
      details: { reason: "stale_page", latestNumber: latest },
    });
  }
  return latest;
}

/** Guarda una versión nueva. No cambia lo publicado. */
export async function savePageVersion(
  deps: PageDeps,
  actor: Actor,
  input: PageVersionInput,
): Promise<SavedPageVersion> {
  const note = cleanNote(input.note);
  await assertPage(deps.db, actor, "page.edit", input.workspaceId, input.pageId);
  const before = await findRow(deps.db, input);
  // Antes de ocupar un hilo; con el candado se mira otra vez.
  await assertBase(deps.db, before.id, input.baseNumber);
  // Fuera de la transacción, como al crear: lo que dice es un aviso.
  const result = await review(deps, actor, before.workspaceId, input.document, before.id, {
    signal: input.signal,
    saving: true,
  });
  return deps.db.transaction(async (tx) => {
    const current = await assertPage(tx, actor, "page.edit", input.workspaceId, input.pageId);
    // El candado de la página ordena los números de versión y las publicaciones.
    const row = await findRow(tx, input, true);
    const latest = await assertBase(tx, row.id, input.baseNumber);
    assertValid(result);
    assertReadsDatasets(current, row.workspaceId, declaredDatasetIds(result.doc));
    await assertReadsModels(tx, current, row.workspaceId, result.doc);
    const version = await insertVersion(
      tx,
      actor,
      row,
      latest + 1,
      input.document,
      result.doc,
      note,
    );
    await tx.update(page).set({ updatedAt: new Date() }).where(eq(page.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "page.version_saved",
      entityType: "page",
      entityId: row.id,
      after: { versionId: version.id, number: version.number, note },
    });
    return {
      version: await versionSummary(tx, version, row.publishedVersionId),
      check: result.check,
    };
  });
}

// ── Cambiar la ficha ───────────────────────────────────────────────────────────────────

export interface PageRename extends PageTarget, Cancellable {
  name: string;
  folder?: string | null | undefined;
  /** Lo que veía quien pide: su lista puede ser de hace rato. */
  from: { name: string; folder: string | null };
}

/**
 * Cambia el nombre y la carpeta; la dirección no, que es lo que otros tienen guardado. El título que
 * se dibuja es del documento y nace igual al nombre: si nadie lo cambió, lo sigue con una versión
 * nueva, que como toda versión se ve recién al publicarla (ADR 0252).
 */
export async function renamePage(
  deps: PageDeps,
  actor: Actor,
  input: PageRename,
): Promise<{ retitled: boolean }> {
  const name = cleanName(input.name);
  const folder = cleanFolder(input.folder);
  await assertPage(deps.db, actor, "page.edit", input.workspaceId, input.pageId);
  const before = await findRow(deps.db, input);
  const base = await latestNumberOf(deps.db, before.id);
  const [latest] = await deps.db
    .select({ document: pageVersion.document })
    .from(pageVersion)
    .where(and(eq(pageVersion.pageId, before.id), eq(pageVersion.number, base)));
  const stored = latest?.document as Record<string, unknown> | undefined;
  const document =
    name !== before.name && stored?.title === before.name ? { ...stored, title: name } : null;
  // Fuera de la transacción, como al guardar: la revisión espera un hilo.
  const result =
    document === null
      ? null
      : await review(deps, actor, before.workspaceId, document, before.id, {
          signal: input.signal,
          saving: true,
        });
  return deps.db.transaction(async (tx) => {
    const current = await assertPage(tx, actor, "page.edit", input.workspaceId, input.pageId);
    const row = await findRow(tx, input, true);
    if (row.name === name && row.folder === folder) return { retitled: false };
    // Quien pide cambia lo que veía, y lo revisado salió de `before`: si otra persona cambió algo
    // desde entonces, se rechaza en vez de deshacerle el cambio.
    const { from } = input;
    if (row.name !== from.name || row.folder !== from.folder || row.name !== before.name) {
      throw new AppError("conflict", "The page changed since it was loaded", {
        details: { reason: "stale_page" },
      });
    }
    let versionId: string | undefined;
    if (document !== null && result !== null) {
      await assertBase(tx, row.id, base);
      assertValid(result);
      // Toda versión nueva pide lo mismo por sus datasets (ADR 0183, punto 3).
      assertReadsDatasets(current, row.workspaceId, declaredDatasetIds(result.doc));
      await assertReadsModels(tx, current, row.workspaceId, result.doc);
      versionId = (await insertVersion(tx, actor, row, base + 1, document, result.doc, null)).id;
    }
    await tx.update(page).set({ name, folder, updatedAt: new Date() }).where(eq(page.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "page.renamed",
      entityType: "page",
      entityId: row.id,
      before: { name: row.name, folder: row.folder },
      after: { name, folder, ...(versionId === undefined ? {} : { versionId }) },
    });
    return { retitled: versionId !== undefined };
  });
}

// ── Borrar y restaurar ─────────────────────────────────────────────────────────────────

/**
 * Borrar marca la página y no quita nada: sus versiones, lo publicado y lo que cada persona recordó
 * se quedan para restaurarla. Desde ya no se abre, no da datos ni aparece en listas (ADR 0252).
 */
export async function deletePage(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget,
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await assertPage(tx, actor, "page.edit", target.workspaceId, target.pageId);
    const row = await findRow(tx, target, true);
    const now = new Date();
    await tx.update(page).set({ deletedAt: now, updatedAt: now }).where(eq(page.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "page.deleted",
      entityType: "page",
      entityId: row.id,
      before: {
        name: row.name,
        slug: row.slug,
        folder: row.folder,
        publishedVersionId: row.publishedVersionId,
      },
    });
  });
}

/** Cuántas veces se vuelve a buscar dirección si una página nueva la toma justo antes. */
const RESTORE_ATTEMPTS = 3;

/**
 * Trae de vuelta una página borrada tal como estaba. Si otra tomó su dirección, vuelve con un
 * número al final. Volver a mostrar lo publicado es darle sus datos a quien la vea, así que pide lo
 * mismo que publicar (ADR 0183, punto 3). Restaurar una que no está borrada no hace nada.
 */
export async function restorePage(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  target: PageTarget,
): Promise<{ slug: string }> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await deps.db.transaction((tx) => restoreRow(tx, actor, target));
    } catch (error) {
      const taken = isUniqueViolation(error, "page_workspace_slug_unique");
      if (!taken || attempt === RESTORE_ATTEMPTS) throw error;
    }
  }
}

async function restoreRow(
  tx: Parameters<Parameters<PageDeps["db"]["transaction"]>[0]>[0],
  actor: Actor,
  target: PageTarget,
): Promise<{ slug: string }> {
  const current = await assertPage(tx, actor, "page.edit", target.workspaceId, target.pageId);
  if (!isUuid(target.pageId)) throw notFound();
  // Las restauraciones de un espacio van de a una: varias a la vez elegirían la misma dirección
  // libre. `no key update` no estorba a quien inserta filas del espacio, como páginas o auditoría.
  await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.id, target.workspaceId))
    .for("no key update");
  const [row] = await tx
    .select()
    .from(page)
    .where(and(eq(page.id, target.pageId), eq(page.workspaceId, target.workspaceId)))
    .for("update");
  if (!row) throw notFound();
  if (row.deletedAt === null) return { slug: row.slug };
  if (row.publishedVersionId !== null) {
    const published = await versionRow(tx, row.id, row.publishedVersionId);
    assertReadsDatasets(current, row.workspaceId, published.datasetIds);
    const { value } = pageDocument.parse(published.document);
    await assertReadsModels(tx, current, row.workspaceId, value);
  }
  const live = await tx
    .select({ slug: page.slug })
    .from(page)
    .where(and(eq(page.workspaceId, row.workspaceId), isNull(page.deletedAt)));
  const taken = new Set(live.map((each) => each.slug));
  let slug = row.slug;
  for (let n = 2; taken.has(slug); n += 1) slug = numberedSlug(row.slug, n);
  await tx
    .update(page)
    .set({ deletedAt: null, slug, updatedAt: new Date() })
    .where(eq(page.id, row.id));
  await recordAudit(tx, {
    workspaceId: row.workspaceId,
    actorId: actor.userId,
    action: "page.restored",
    entityType: "page",
    entityId: row.id,
    after: { name: row.name, slug, folder: row.folder },
  });
  return { slug };
}

export interface DeletedPage {
  id: string;
  name: string;
}

/** Las páginas borradas, de la más reciente a la más vieja: solo para quien puede restaurarlas. */
export async function listDeletedPages(
  deps: Pick<PageDeps, "db">,
  actor: Actor,
  workspaceId: string,
): Promise<DeletedPage[]> {
  await assertPage(deps.db, actor, "page.edit", workspaceId);
  return deps.db
    .select({ id: page.id, name: page.name })
    .from(page)
    .where(and(eq(page.workspaceId, workspaceId), isNotNull(page.deletedAt)))
    .orderBy(desc(page.deletedAt), page.id)
    .limit(PAGE_LIST_LIMIT);
}

// ── Publicar y volver ──────────────────────────────────────────────────────────────────

/**
 * Cuántas veces se revisa de nuevo si lo que la página nombra cambia mientras se revisa. Pasadas,
 * la publicación se rechaza con `page_references_changed` y no cambia nada.
 */
export const PUBLISH_REVIEW_ATTEMPTS = 3;

/** La revisión de la versión que se quiere publicar, o `null` si ya es la publicada. */
async function reviewToPublish(
  deps: PageDeps,
  actor: Actor,
  target: PageTarget & { versionId: string } & Cancellable,
): Promise<Review | null> {
  await assertPage(deps.db, actor, "page.edit", target.workspaceId, target.pageId);
  const row = await findRow(deps.db, target);
  const version = await versionRow(deps.db, row.id, target.versionId);
  if (row.publishedVersionId === version.id) return null;
  return review(deps, actor, row.workspaceId, version.document, row.id, {
    signal: target.signal,
    saving: false,
  });
}

/**
 * Publica una versión: desde ahora es la que ve quien puede ver la página. Publicar una más vieja
 * que la actual es volver a ella, y queda anotado así. Las dos revisan las referencias contra lo
 * que hay hoy. Publicar la que ya está publicada no hace nada.
 *
 * La revisión espera un hilo, así que corre sin transacción ni candados. Después, con la página, sus
 * reglas y sus datasets tomados, se vuelve a leer lo que la página nombra: solo se publica si es
 * exactamente lo que se revisó (la versión no cambia y los tipos de widget son los del proceso). Si
 * cambió, se revisa de nuevo.
 */
export async function publishPageVersion(
  deps: PageDeps,
  actor: Actor,
  target: PublishTarget & Cancellable,
): Promise<PageVersionSummary> {
  for (let attempt = 0; attempt < PUBLISH_REVIEW_ATTEMPTS; attempt += 1) {
    const reviewed = await reviewToPublish(deps, actor, target);
    const published = await deps.db.transaction((tx) =>
      publishReviewed(tx, actor, target, reviewed),
    );
    if (published !== null) return published;
  }
  throw new AppError("conflict", "What the page uses kept changing while it was reviewed", {
    details: { reason: "page_references_changed" },
  });
}

export type PublishTarget = PageTarget & {
  versionId: string;
  /**
   * La última versión que vio quien publica lo que tiene a la vista. Si ya hay una más nueva, se
   * rechaza. Sin ella se publica la versión pedida: volver a una vieja es eso (ADR 0236).
   */
  baseNumber?: number | undefined;
};

/** Publica con lo revisado, o devuelve `null` si hay que revisar de nuevo. */
async function publishReviewed(
  tx: DatabaseExecutor,
  actor: Actor,
  target: PublishTarget,
  reviewed: Review | null,
): Promise<PageVersionSummary | null> {
  const current = await assertPage(tx, actor, "page.edit", target.workspaceId, target.pageId);
  const row = await findRow(tx, target, true);
  const version = await versionRow(tx, row.id, target.versionId);
  // Con el candado tomado: nadie puede guardar entre esta mirada y la publicación.
  if (target.baseNumber !== undefined) await assertBase(tx, row.id, target.baseNumber);
  if (row.publishedVersionId === version.id) return versionSummary(tx, version, version.id);
  // La columna que lee el motor, tal como quedó guardada: quien publica (también al volver a una
  // versión vieja) tiene que poder leer cada dataset que esa versión le abre a quien la vea (ADR
  // 0183, punto 3). Con el candado de la página tomado y quien pide recién leído.
  assertReadsDatasets(current, row.workspaceId, version.datasetIds);
  await assertReadsModels(tx, current, row.workspaceId, pageDocument.parse(version.document).value);
  // Era la publicada cuando se miró y ya no lo es: falta revisarla.
  if (reviewed === null) return null;
  assertValid(reviewed);
  const facts = await loadFacts(tx, row.workspaceId, reviewed.doc, row.id, true);
  if (!isDeepStrictEqual(facts, reviewed.facts)) return null;
  if (!reviewed.check.publishable) {
    throw new AppError("validation_failed", "The page has broken references", {
      details: { reason: "page_not_publishable", problems: reviewed.check.problems },
    });
  }
  const previous =
    row.publishedVersionId === null ? null : await versionRow(tx, row.id, row.publishedVersionId);
  await tx.update(page).set({ publishedVersionId: version.id }).where(eq(page.id, row.id));
  await recordAudit(tx, {
    workspaceId: row.workspaceId,
    actorId: actor.userId,
    action: "page.published",
    entityType: "page",
    entityId: row.id,
    before: previous ? { id: previous.id, number: previous.number } : null,
    after: {
      versionId: version.id,
      number: version.number,
      // Se vuelve a una versión más vieja que la que estaba publicada.
      rollback: previous !== null && version.number < previous.number,
    },
  });
  return versionSummary(tx, version, version.id);
}

// ── Dónde se usa un dataset ────────────────────────────────────────────────────────────

/**
 * Las páginas cuya versión publicada o última versión declaran el dataset, o nombran una regla de
 * comparación que lo lee como calendario. Las versiones viejas
 * no cuentan: nadie las ve, y volver a una la revisa de nuevo. Cada uso lleva nombre e id solo si
 * quien pregunta puede ver de dónde sale: lo publicado pide `page.view`; lo que solo está en la
 * última versión, `page.edit`. Sin eso sabe que hay un uso (borrar sigue pidiendo confirmar).
 */
export const pageDatasetUsages: DatasetUsageProvider = async (db, target) => {
  const latest = sql`${pageVersion.number} = (select max(v.number) from page_version v where v.page_id = ${page.id})`;
  const declares = sql`${pageVersion.datasetIds} @> array[${target.datasetId.toLowerCase()}]::uuid[]`;
  // El calendario de una regla que la página nombra también es un dataset en uso (ADR 0162).
  const rules = await calendarRuleNames(db, target.workspaceId, target.datasetId);
  const uses =
    rules.length === 0 ? declares : or(declares, versionNamesRule(rules.map((r) => r.name)));
  const rows = await db
    .select({
      id: page.id,
      name: page.name,
      published: sql<boolean>`coalesce(bool_or(${pageVersion.id} = ${page.publishedVersionId}), false)`,
    })
    .from(page)
    .innerJoin(pageVersion, eq(pageVersion.pageId, page.id))
    .where(
      and(
        eq(page.workspaceId, target.workspaceId),
        isNull(page.deletedAt),
        uses,
        or(eq(pageVersion.id, page.publishedVersionId), latest),
      ),
    )
    .groupBy(page.id)
    .orderBy(asc(page.name), asc(page.id))
    .limit(PAGE_LIST_LIMIT);
  const resource = { type: "page", workspaceId: target.workspaceId } as const;
  const views = can(target.actor, "page.view", resource);
  const edits = can(target.actor, "page.edit", resource);
  return rows.map((r) => {
    const visible = edits || (views && r.published);
    return { kind: "page", id: visible ? r.id : "", name: visible ? r.name : "" };
  });
};
