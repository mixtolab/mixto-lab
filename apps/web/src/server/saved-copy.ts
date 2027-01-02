/**
 * The saved copy of a dataset (F4 task 3, ADR 0269): what it came from, whether it still holds and how it is
 * read. It opens no source or decides access: the engine (`query-run.ts`) asks here whether there is a copy
 * to read and, if there is, reads it with the same limits and the same access decision as any query.
 *
 * A copy holds only if it came from the version that is going to be run and from today's state of its
 * connection or, if the dataset reads from others, of its sources (`dataset-chain.ts`, ADR 0275). (ADR 0237).
 * The fingerprint of what produced it is compared, not a mark someone has to remember to turn off: publishing
 * another version, changing where the connection points or the workspace time zone (if the query uses it)
 * leaves it out without anyone warning. Going back to what was before lets it hold again, because it is the
 * same.
 */
import { createHash } from "node:crypto";
import { type JsonValue, quoteIdentifier, type SqlDialect } from "@mixto/connectors";
import {
  AppError,
  isUuid,
  type MaterializationColumn,
  materializationColumnsDocument,
  type SavedCopyInputs,
  savedCopyInputsDocument,
  uuidv7,
} from "@mixto/core";
import type { Calculation } from "@mixto/core/formula";
import { type DatabaseExecutor, dataset, datasetCopy, datasetSaved } from "@mixto/db";
import { keepsInstants, type SavedDatasetsOwner } from "@mixto/platform";
import {
  type CalculatedSource,
  type CompiledQuery,
  type DatetimeKind,
  type ParsedTemplate,
  withCalculatedColumns,
} from "@mixto/query";
import { and, eq, inArray } from "drizzle-orm";
import { stable } from "./query-cache";

/** The slot of the store where the copies of a workspace live. */
export const savedPlaceOf = (workspaceId: string): SavedDatasetsOwner => ({
  workspaceId,
  savedDatasets: true,
});

/** The name of the table of a copy. It comes from its number: each refresh writes a new table. */
export const copyTableOf = (copyId: string): string => `c_${copyId.replaceAll("-", "")}`;

export const newCopyId = (): string => uuidv7();

/** What is needed of a copy to read it and to say from when it is. */
export interface SavedCopy {
  readonly id: string;
  /** What it came from (`copyFingerprint`), as noted on saving it. */
  readonly fingerprint: string;
  readonly columns: readonly string[];
  /** The same ones, with their type: with them it is checked that the origin's policy fits. */
  readonly described: readonly MaterializationColumn[];
  readonly positionColumn: string;
  /** How many rows it has. */
  readonly rowCount: number;
  readonly readAt: Date;
  /** How often it is expected to be up to date; `null` if not declared. */
  readonly expectedSeconds: number | null;
  /** Which copies it came from; `null` if it does not read from other datasets. */
  readonly inputs: SavedCopyInputs | null;
  /** What is already known of those copies. */
  readonly sources: SourcesState;
}

/** How the copies one came from are: behind, or until when they are up to date. */
export interface SourcesState {
  /** Some source already has another copy, or it came from copies that were left behind. */
  readonly behind: boolean;
  /** When the first of them goes past the freshness expected of it. */
  readonly dueAt: Date | null;
}

export const NO_SOURCES: SourcesState = { behind: false, dueAt: null };

/** What there is saved for a run. */
export type SavedState =
  /** The dataset is queried live. */
  | { readonly kind: "live" }
  /** `unavailable`: its owner asked not to go to the source when there is no copy. */
  | { readonly kind: "copy"; readonly copy: SavedCopy; readonly unavailable: boolean }
  /** It is in saved mode and no copy holds. */
  | { readonly kind: "none"; readonly unavailable: boolean };

/** What keeps a query from being saved. Empty: it can be. */
export interface CopyBlockers {
  /** Its parameters: each value would give another result, and the copy is a single one. */
  readonly parameters: string[];
  /** The variables of whoever looks that it names: the copy is the same for everyone. */
  readonly variables: string[];
}

/** Checks what the query names. What changes per person is filtered with row policies. */
export function copyBlockers(
  parameters: readonly { name: string }[],
  template: Pick<ParsedTemplate, "contextVariables">,
): CopyBlockers {
  return {
    parameters: parameters.map((parameter) => parameter.name),
    variables: [...template.contextVariables].filter((name) => name.startsWith("user.")).sort(),
  };
}

export function savedBlockedError(blockers: CopyBlockers): AppError {
  return new AppError("validation_failed", "This query cannot be saved as a copy", {
    details: { reason: "saved_not_possible", ...blockers },
  });
}

/**
 * The context variables that enter the fingerprint: those of the workspace. The clock not, because
 * a copy is from when it was read; and the person's cannot be there (`copyBlockers`).
 */
export function copyContext(context: JsonValue): Record<string, JsonValue> {
  if (context === null || typeof context !== "object" || Array.isArray(context)) return {};
  return Object.fromEntries(
    Object.entries(context as Record<string, JsonValue>).filter(([name]) => name !== "now"),
  );
}

/**
 * The fingerprint of what produces a copy: the connection as it is, the version and the context. In
 * a dataset that reads from others there is no connection, and in its place goes what they read
 * (`chainStamp`).
 */
export function copyFingerprint(source: {
  connectionId: string | null;
  connectionStamp: string;
  versionId: string;
  context: Record<string, JsonValue>;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "saved-copy/v1",
        source.connectionId,
        source.connectionStamp,
        source.versionId,
        stable(source.context),
      ]),
      "utf8",
    )
    .digest("hex");
}

/**
 * Whether the copy went past the freshness expected of it, or whether something it came from was
 * left behind or went past its own: a copy built with another late one is late.
 */
export function isLate(
  copy: Pick<SavedCopy, "readAt" | "expectedSeconds"> & { sources?: SourcesState },
  now: Date,
): boolean {
  const { behind, dueAt } = copy.sources ?? NO_SOURCES;
  if (behind || (dueAt !== null && now > dueAt)) return true;
  if (copy.expectedSeconds === null) return false;
  return now.getTime() - copy.readAt.getTime() > copy.expectedSeconds * 1000;
}

export const readCopyInputs = (stored: unknown): SavedCopyInputs | null =>
  stored === null || stored === undefined ? null : savedCopyInputsDocument.parse(stored).value;

/**
 * How the copies one came from are today, and theirs. One that is no longer the one read (it was
 * refreshed, saved mode was turned off, the dataset was deleted) leaves behind whoever used it.
 */
export async function sourcesState(
  db: DatabaseExecutor,
  workspaceId: string,
  inputs: SavedCopyInputs | null,
  seen: Set<string> = new Set(),
): Promise<SourcesState> {
  if (inputs === null || inputs.sources.length === 0) return NO_SOURCES;
  const rows = await db
    .select({
      datasetId: datasetSaved.datasetId,
      enabled: datasetSaved.enabled,
      expectedSeconds: datasetSaved.expectedSeconds,
      copyId: datasetCopy.id,
      readAt: datasetCopy.readAt,
      inputs: datasetCopy.inputs,
    })
    .from(datasetSaved)
    .leftJoin(datasetCopy, eq(datasetCopy.id, datasetSaved.copyId))
    .where(
      and(
        eq(datasetSaved.workspaceId, workspaceId),
        inArray(
          datasetSaved.datasetId,
          inputs.sources.map((source) => source.datasetId),
        ),
      ),
    );
  const current = new Map(rows.map((row) => [row.datasetId, row]));
  let behind = false;
  let dueAt: Date | null = null;
  const soonest = (other: Date | null) => {
    if (other !== null && (dueAt === null || other < dueAt)) dueAt = other;
  };
  for (const input of inputs.sources) {
    const row = current.get(input.datasetId);
    if (!row?.enabled || row.copyId !== input.copyId || row.readAt === null) {
      behind = true;
      continue;
    }
    if (row.expectedSeconds !== null) {
      soonest(new Date(row.readAt.getTime() + row.expectedSeconds * 1000));
    }
    if (seen.has(input.copyId)) continue;
    seen.add(input.copyId);
    const deeper = await sourcesState(db, workspaceId, readCopyInputs(row.inputs), seen);
    behind ||= deeper.behind;
    soonest(deeper.dueAt);
  }
  return { behind, dueAt };
}

/**
 * Whether the dataset is in saved mode. It says neither that there is a copy that holds nor who can
 * read it: only that it is worth asking for it before going to the source.
 */
export async function readsFromCopy(
  db: DatabaseExecutor,
  { workspaceId, datasetId }: { workspaceId: string; datasetId: string },
): Promise<boolean> {
  if (!isUuid(datasetId)) return false;
  const [row] = await db
    .select({ enabled: datasetSaved.enabled })
    .from(datasetSaved)
    .where(and(eq(datasetSaved.datasetId, datasetId), eq(datasetSaved.workspaceId, workspaceId)));
  return row?.enabled === true;
}

/**
 * What there is saved to run this version of a dataset. `avoid` are the copies this same run
 * already looked for in the store and did not find.
 */
export async function savedStateOf(
  db: DatabaseExecutor,
  run: {
    workspaceId: string;
    datasetId: string;
    /** `null` in a dataset that reads from others. */
    connectionId: string | null;
    versionId: string;
    context: JsonValue;
    /**
     * Today's state of the connection (`currentConnectionStamp`) or of the sources (`chainStamp`).
     * It is only asked for if there is a copy.
     */
    connectionStamp: () => Promise<string | null>;
  },
  avoid: ReadonlySet<string>,
): Promise<SavedState> {
  const [row] = await db
    .select({
      enabled: datasetSaved.enabled,
      fallback: datasetSaved.fallback,
      expectedSeconds: datasetSaved.expectedSeconds,
      copyId: datasetCopy.id,
      fingerprint: datasetCopy.fingerprint,
      columns: datasetCopy.columns,
      positionColumn: datasetCopy.positionColumn,
      rowCount: datasetCopy.rowCount,
      readAt: datasetCopy.readAt,
      inputs: datasetCopy.inputs,
    })
    .from(datasetSaved)
    .innerJoin(dataset, eq(dataset.id, datasetSaved.datasetId))
    .leftJoin(datasetCopy, eq(datasetCopy.id, datasetSaved.copyId))
    .where(
      and(eq(datasetSaved.datasetId, run.datasetId), eq(datasetSaved.workspaceId, run.workspaceId)),
    );
  if (row === undefined || !row.enabled) return { kind: "live" };
  const unavailable = row.fallback === "unavailable";
  const none = { kind: "none", unavailable } as const;
  if (
    row.copyId === null ||
    row.fingerprint === null ||
    row.positionColumn === null ||
    row.rowCount === null ||
    row.readAt === null ||
    avoid.has(row.copyId)
  ) {
    return none;
  }
  const stamp = await run.connectionStamp();
  if (
    stamp === null ||
    row.fingerprint !==
      copyFingerprint({
        connectionId: run.connectionId,
        connectionStamp: stamp,
        versionId: run.versionId,
        context: copyContext(run.context),
      })
  ) {
    return none;
  }
  const { columns } = materializationColumnsDocument.parse(row.columns).value;
  const inputs = readCopyInputs(row.inputs);
  return {
    kind: "copy",
    unavailable,
    copy: {
      id: row.copyId,
      fingerprint: row.fingerprint,
      columns: columns.map((column) => column.name),
      described: columns,
      positionColumn: row.positionColumn,
      rowCount: row.rowCount,
      readAt: row.readAt,
      expectedSeconds: row.expectedSeconds,
      inputs,
      sources: await sourcesState(db, run.workspaceId, inputs),
    },
  };
}

/** What is needed of a copy to read its rows. */
type CopyTable = Pick<SavedCopy, "id" | "described">;

/**
 * The rows of a copy, without order, to read them inside another query (ADR 0272). All the names
 * come from what was saved on copying, never from the dataset text.
 */
export function copyRows({ id, described }: CopyTable, dialect: SqlDialect): CompiledQuery {
  const columns = described.map(({ name }) => quoteIdentifier(dialect, name)).join(", ");
  return { sql: `select ${columns} from ${quoteIdentifier(dialect, copyTableOf(id))}`, params: [] };
}

/** The query that reads a whole copy, in the order in which the source delivered it. */
export function copyStatement(copy: SavedCopy, dialect: SqlDialect): CompiledQuery {
  const { sql, params } = copyRows(copy, dialect);
  return { sql: `${sql} order by ${quoteIdentifier(dialect, copy.positionColumn)}`, params };
}

/** What each date and time column of a copy brings: it was noted on saving it. */
export const copyDatetimes = (
  described: readonly MaterializationColumn[],
): Record<string, DatetimeKind> =>
  Object.fromEntries(
    described.flatMap((column) =>
      column.type === "datetime"
        ? [[column.name, keepsInstants(column) ? ("instant" as const) : ("wall" as const)]]
        : [],
    ),
  );

/** What the calculated columns of a dataset are worked out from in its copy (ADR 0520). */
export const calculatedInCopy = (
  { described }: Pick<SavedCopy, "described">,
  calculation: Calculation,
): CalculatedSource => ({
  ...calculation,
  types: described.map(({ name, type }) => ({ name, type })),
  datetimes: copyDatetimes(described),
});

/**
 * The same rows as `copyRows`, with the calculated columns among `names`. `firstParameter`: the place of its first
 * value in the statement it goes in.
 */
export function calculatedCopyRows(
  copy: CopyTable,
  dialect: SqlDialect,
  calculation: Calculation | null,
  names: ReadonlySet<string>,
  firstParameter: number,
): CompiledQuery {
  const rows = copyRows(copy, dialect);
  if (calculation === null) return rows;
  return withCalculatedColumns(rows, calculatedInCopy(copy, calculation), names, dialect, {
    keepOrder: false,
    firstParameter,
  });
}
