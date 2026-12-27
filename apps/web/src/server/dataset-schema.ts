/**
 * Aviso de cambio de esquema de un dataset (tarea 14 de F1, ADR 0038).
 *
 * Cada vez que se ejecuta la versión publicada de un dataset, las columnas que entregó la
 * fuente se comparan con las que esa versión guardó al publicarse. Si no calzan, el dataset
 * queda marcado (`dataset.schema_change`) con cada columna que cambió; si vuelven a calzar, la
 * marca se quita. El aviso vale solo para la versión con que se comparó: al publicar otra, se
 * ignora hasta que esa se ejecute.
 *
 * Solo la versión publicada marca. Un borrador cambia sus columnas cuando quien edita cambia la
 * consulta, y eso no es un cambio de la fuente.
 */
import {
  type Actor,
  compareResultSchemas,
  type DatasetColumn,
  type DatasetSchemaChange,
  type DatasetSchemaChangeDocument,
  datasetSchemaChangeDocument,
  documentErrorReason,
  type Logger,
  type MeasuredColumn,
  normalizeResultColumns,
} from "@mixto/core";
import { type Database, dataset, recordAudit } from "@mixto/db";
import { eq } from "drizzle-orm";

/** Lee el aviso guardado. Uno que esta versión de la app no sabe leer se trata como ausente. */
export function readSchemaChange(raw: unknown): DatasetSchemaChangeDocument | null {
  if (raw === null || raw === undefined) return null;
  try {
    return datasetSchemaChangeDocument.parse(raw).value;
  } catch {
    return null;
  }
}

/**
 * El aviso guardado lo escribió una versión más nueva de la app. No se muestra (no se sabe leer)
 * y tampoco se pisa ni se borra: es de quien lo escribió (ADR 0005).
 */
function writtenByNewerApp(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  try {
    datasetSchemaChangeDocument.parse(raw);
    return false;
  } catch (error) {
    return documentErrorReason(error) === "newer_version";
  }
}

/**
 * El aviso que vale hoy: el que se comparó con la versión que está publicada. Un aviso de una
 * versión anterior no dice nada de lo que ven los lectores ahora.
 */
export function currentSchemaChange(
  raw: unknown,
  publishedNumber: number | null,
): DatasetSchemaChangeDocument | null {
  const change = readSchemaChange(raw);
  return change !== null && change.versionNumber === publishedNumber ? change : null;
}

const sameChanges = (a: readonly DatasetSchemaChange[], b: readonly DatasetSchemaChange[]) =>
  JSON.stringify(a) === JSON.stringify(b);

export interface ObservedSchema {
  workspaceId: string;
  datasetId: string;
  /** La versión publicada que se ejecutó, y todo lo que guardó, también lo que hoy se oculta. */
  version: { id: string; number: number; columns: readonly DatasetColumn[] };
  /**
   * Las columnas que la política del dataset oculta (ADR 0032). No llegan en `measured`, así que
   * tampoco se comparan: la línea base es lo que la versión guardó menos esto.
   */
  hidden: readonly string[];
  /** Las columnas que entregó la fuente a quien pidió, sin las ocultas. */
  measured: readonly MeasuredColumn[];
}

type Step = "nothing" | "clear" | "write";

/**
 * Qué hay que hacer con el aviso guardado en `row`, dado lo que se acaba de comparar. Nada si la
 * versión ya no es la publicada, o si el aviso lo escribió una versión más nueva de la app (no se
 * pisa: ADR 0005).
 */
function nextStep(
  row: { workspaceId: string; publishedVersionId: string | null; schemaChange: unknown },
  observed: ObservedSchema,
  changes: readonly DatasetSchemaChange[],
): Step {
  const { version } = observed;
  if (row.workspaceId !== observed.workspaceId || row.publishedVersionId !== version.id) {
    return "nothing";
  }
  if (writtenByNewerApp(row.schemaChange)) return "nothing";
  if (changes.length === 0) return row.schemaChange === null ? "nothing" : "clear";
  const existing = currentSchemaChange(row.schemaChange, version.number);
  return existing && sameChanges(existing.changes, changes) ? "nothing" : "write";
}

/**
 * Compara lo que entregó la fuente con lo que guardó la versión publicada y deja el aviso al
 * día. Devuelve los cambios que quedan marcados. No hace nada si la versión ya no es la
 * publicada, si la versión no guardó columnas (no hay con qué comparar), si el resultado trae
 * más columnas de las que se pueden guardar o si el aviso guardado es de una app más nueva.
 *
 * Si hay con qué comparar se compara siempre, aunque la política oculte todas las columnas que
 * guardó la versión: la línea base queda vacía, y cualquier columna que llegue es nueva y se
 * avisa. "No guardó columnas" se decide con lo que guardó la versión, no con lo que queda
 * después de ocultar.
 *
 * Casi siempre no hay nada que escribir: eso se ve sin candado, para que cada ejecución de la
 * publicada no haga fila detrás de las demás ni de quien guarda el dataset. Solo cuando hay que
 * escribir se toma el candado y se vuelve a mirar. Marcar no cambia `updated_at`: el dataset no
 * lo cambió nadie.
 */
export async function observeResultSchema(
  deps: { db: Database; logger: Logger; now?: () => Date },
  actor: Actor,
  observed: ObservedSchema,
): Promise<DatasetSchemaChange[]> {
  const { version } = observed;
  if (version.columns.length === 0) return [];
  const normalized = normalizeResultColumns(observed.measured);
  if (normalized === null) return [];
  const hidden = new Set(observed.hidden);
  const baseline = version.columns.filter((column) => !hidden.has(column.name));
  const changes = compareResultSchemas(baseline, normalized.columns);
  /** Lo que queda marcado cuando no hay nada que escribir. */
  const unchanged = (row: { publishedVersionId: string | null; schemaChange: unknown }) =>
    row.publishedVersionId === version.id && !writtenByNewerApp(row.schemaChange) ? changes : [];

  const [seen] = await deps.db.select().from(dataset).where(eq(dataset.id, observed.datasetId));
  if (!seen) return [];
  if (nextStep(seen, observed, changes) === "nothing") return unchanged(seen);

  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(dataset)
      .where(eq(dataset.id, observed.datasetId))
      .for("update");
    if (!row) return [];
    const step = nextStep(row, observed, changes);
    if (step === "nothing") return unchanged(row);
    if (step === "clear") {
      await tx
        .update(dataset)
        .set({ schemaChange: null, updatedAt: row.updatedAt })
        .where(eq(dataset.id, row.id));
      return [];
    }

    const existing = currentSchemaChange(row.schemaChange, version.number);
    const detectedAt = existing?.detectedAt ?? (deps.now?.() ?? new Date()).toISOString();
    const document = datasetSchemaChangeDocument.serialize({
      versionNumber: version.number,
      detectedAt,
      changes,
    });
    await tx
      .update(dataset)
      .set({ schemaChange: document, updatedAt: row.updatedAt })
      .where(eq(dataset.id, row.id));
    await recordAudit(tx, {
      workspaceId: row.workspaceId,
      actorId: actor.userId,
      action: "dataset.schema_changed",
      entityType: "dataset",
      entityId: row.id,
      before: existing
        ? { versionNumber: existing.versionNumber, changes: existing.changes }
        : null,
      after: { versionNumber: version.number, changes },
    });
    deps.logger.warn("dataset.schema_changed", {
      datasetId: row.id,
      versionNumber: version.number,
      columns: changes.map((c) => c.column),
    });
    return changes;
  });
}
