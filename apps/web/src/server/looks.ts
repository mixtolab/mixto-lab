/** The rows of a table that are being looked at (ADR 0392). */
import { type Actor, isAppError } from "@mixto/core";
import { keepLooked, lookedCount, type RowLook } from "@mixto/query";
import { type ChainDeps, dialectOf } from "./dataset-chain";
import { assertChangesDataset, type DatasetDeps, type DatasetTarget, getDataset } from "./datasets";
import {
  type QueryRunDeps,
  type QueryRunRequest,
  type QueryRunResponse,
  runQuery,
} from "./query-run";

/**
 * How many rows say what is looked for, in all of it. When they did not fit in what was brought, the
 * source counts them. `null`: it could not, and the rows that did come are seen anyway.
 */
export async function countLooked(
  deps: QueryRunDeps,
  actor: Actor,
  workspaceId: string,
  request: QueryRunRequest,
  brought: Pick<QueryRunResponse, "rows" | "truncated">,
): Promise<number | null> {
  const { looks, limits: _, onDialect: __, ...same } = request;
  if (looks === undefined || !brought.truncated) return brought.rows.length;
  try {
    const counted = await runQuery(deps, actor, workspaceId, {
      ...same,
      pushdown: lookedCount(looks),
    });
    const count = Number(counted.rows[0]?.[0] ?? Number.NaN);
    return Number.isSafeInteger(count) ? count : null;
  } catch (error) {
    if (isAppError(error) && request.signal?.aborted !== true) return null;
    throw error;
  }
}

/**
 * Keeping only them: the query of a table, written with their condition. It saves nothing and reads
 * no data: whoever edits decides what to do with it.
 */

export async function keepRows(
  deps: Pick<DatasetDeps, "db" | "registry"> & ChainDeps,
  actor: Actor,
  {
    query,
    looks,
    ...target
  }: DatasetTarget & {
    readonly query: string;
    readonly looks: readonly RowLook[];
  },
): Promise<string | null> {
  // It answers with the query written whole, which is not for whoever only looks at the rows.
  await assertChangesDataset(deps, actor, target);
  const { connectorId } = await getDataset(deps, actor, target);
  const dialect = dialectOf(deps, connectorId);
  return dialect === null ? null : keepLooked(query, dialect, looks);
}
