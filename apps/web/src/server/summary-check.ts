/**
 * The check of a summary on refreshing it (ADR 0307): its new copy is compared with the copy of the
 * detail it came from, before anyone sees it. A model answers with a summary without looking at the
 * detail, so this is where a declaration that is not true is found.
 *
 * If they do not give the same, the refresh fails (`summary_mismatch`) and the previous copy stays. If
 * they do, the new copy is noted as checked, and only a checked one is offered to a model
 * (`model-query.ts`).
 */

import { quoteIdentifier } from "@mixto/connectors";
import { AppError, type DatasetDefinition, materializationColumnsDocument } from "@mixto/core";
import { datasetCopy } from "@mixto/db";
import type { LoadedTable } from "@mixto/platform";
import { checkSummary } from "@mixto/query/model";
import { and, eq } from "drizzle-orm";
import { type ChainTarget, publishedQuery } from "./dataset-chain";
import type { CopySource } from "./query-run";
import { copyTableOf } from "./saved-copy";
import type { SavedDatasetDeps } from "./saved-datasets";

/**
 * The detail a dataset can answer for: the one it summarizes, if it reads only from it. If it reads
 * from others too, its figures can come from somewhere else, and a model never uses it.
 */
export function summarizedDetail(
  definition: Pick<DatasetDefinition, "references" | "summaryOf">,
): string | null {
  const { references, summaryOf } = definition;
  if (summaryOf === null || references.length === 0) return null;
  const detail = summaryOf.datasetId.toLowerCase();
  return references.every((one) => one.datasetId.toLowerCase() === detail) ? detail : null;
}

/**
 * What compares the copy that is being saved with that of its detail, or `null` if it is not a summary
 * a model can use. It returns whether it gives the same; if it does not, it fails.
 */
export async function summaryCheckOf(
  deps: SavedDatasetDeps,
  target: ChainTarget,
  source: Pick<CopySource, "inputs" | "version">,
): Promise<((loaded: LoadedTable) => Promise<boolean>) | null> {
  const { db, store, logger } = deps;
  const { workspaceId, datasetId } = target;
  const query = await publishedQuery(deps, db, target);
  // Another version was published while it was being copied: this copy is not going to be put.
  if (query.definition === null || query.number !== source.version) return null;
  const detailId = summarizedDetail(query.definition);
  const { summaryOf, columns } = query.definition;
  const [input, another] = source.inputs?.sources ?? [];
  if (detailId === null || summaryOf === null || input === undefined || another !== undefined) {
    return null;
  }
  const { definition: detail } = await publishedQuery(deps, db, {
    workspaceId,
    datasetId: input.datasetId,
  });
  if (detail === null) return null;
  const table = copyTableOf(input.copyId);
  const [copy] = await db
    .select({ columns: datasetCopy.columns })
    .from(datasetCopy)
    .where(and(eq(datasetCopy.id, input.copyId), eq(datasetCopy.workspaceId, workspaceId)));
  if (copy === undefined) {
    // The detail was refreshed and its copy already removed: the refresh starts again with the new one.
    throw new AppError("conflict", "A saved copy is no longer there", {
      details: { reason: "saved_copy_gone", table },
    });
  }
  const saved = materializationColumnsDocument.parse(copy.columns).value.columns;
  return async (loaded) => {
    const verdict = await checkSummary({
      dialect: store.dialect,
      summaryOf,
      summary: { from: loaded.from, columns: loaded.columns, published: columns },
      detail: {
        from: quoteIdentifier(store.dialect, table),
        columns: saved,
        published: detail.columns,
      },
      read: loaded.read,
    });
    if (verdict.kind === "different") {
      throw new AppError(
        "validation_failed",
        "The summary does not give the same as the dataset it summarizes",
        { details: { reason: "summary_mismatch", problems: verdict.problems } },
      );
    }
    if (verdict.kind === "unchecked") {
      // The copy is good for whoever reads it; a model goes on answering from the detail.
      logger.warn("dataset.saved.summary_not_checked", { datasetId, why: verdict.why });
    }
    return verdict.kind === "same";
  };
}
