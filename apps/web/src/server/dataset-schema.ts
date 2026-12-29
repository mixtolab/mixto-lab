/**
 * Notice of schema change of a dataset (F1 task 14, ADR 0038).
 *
 * Each time the published version of a dataset is run, the columns the source delivered are
 * compared with those that version saved on publishing. If they do not fit, the dataset is left
 * marked (`dataset.schema_change`) with each column that changed; if they fit again, the mark is
 * removed. The notice holds only for the version it was compared with: on publishing another, it is
 * ignored until that one is run.
 *
 * Only the published version marks. A draft changes its columns when whoever edits changes the
 * query, and that is not a change of the source.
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

/** Reads the saved notice. One this app version cannot read is treated as absent. */
export function readSchemaChange(raw: unknown): DatasetSchemaChangeDocument | null {
  if (raw === null || raw === undefined) return null;
  try {
    return datasetSchemaChangeDocument.parse(raw).value;
  } catch {
    return null;
  }
}

/**
 * A newer app version wrote the saved notice. It is not shown (it cannot be read) and it is not
 * overwritten or deleted either: it belongs to whoever wrote it (ADR 0005).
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
 * The notice that holds today: the one compared with the version that is published. A notice of an
 * earlier version says nothing of what readers see now.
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
  /** The published version that was run, and everything it saved, also what is hidden today. */
  version: { id: string; number: number; columns: readonly DatasetColumn[] };
  /**
   * The columns the dataset policy hides (ADR 0032). They do not arrive in `measured`, so they are
   * not compared either: the baseline is what the version saved minus this.
   */
  hidden: readonly string[];
  /** The columns the source delivered to whoever asked, without the hidden ones. */
  measured: readonly MeasuredColumn[];
}

type Step = "nothing" | "clear" | "write";

/**
 * What has to be done with the notice saved in `row`, given what was just compared. Nothing if the
 * version is no longer the published one, or if the notice was written by a newer app version (it
 * is not overwritten: ADR 0005).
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
 * Compares what the source delivered with what the published version saved and brings the notice up
 * to date. Returns the changes left marked. It does nothing if the version is no longer the
 * published one, if the version saved no columns (there is nothing to compare with), if the result
 * brings more columns than can be saved or if the saved notice is of a newer app.
 *
 * If there is something to compare with it is always compared, even if the policy hides all the
 * columns the version saved: the baseline is left empty, and any column that arrives is new and is
 * warned. "It saved no columns" is decided with what the version saved, not with what is left after
 * hiding.
 *
 * Almost always there is nothing to write: that is seen without a lock, so that each run of the
 * published one does not queue behind the others or behind whoever saves the dataset. Only when
 * something has to be written is the lock taken and it is looked at again. Marking does not change
 * `updated_at`: nobody changed the dataset.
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
  /** What is left marked when there is nothing to write. */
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
