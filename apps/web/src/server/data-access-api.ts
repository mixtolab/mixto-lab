/**
 * What the data access route of a dataset does, without the HTTP part (ADR 0273): it builds the
 * sheet whoever administers access sees and passes the change of column classes to the service
 * (`data-access.ts`), which is the one that asks for the permission, takes care that two changes do
 * not overwrite each other and leaves the audit.
 *
 * The sheet brings, besides the saved classes, what is needed to choose knowing what happens:
 * - The columns the published version saved. The policy names result columns, and if it names one
 *   the result does not bring the engine delivers nothing (ADR 0032, rule 6).
 * - Whether the connection already has some policy. The first one changes who can write free SQL
 *   against it and publish, move or delete its datasets.
 * - The other published datasets of the connection that have no policy: they keep delivering all
 *   their columns, also if they read the same table.
 *
 * The column names are not data (ADR 0032): the sheet brings no value.
 */
import { AppError, can, datasetDefinitionDocument, isUuid } from "@mixto/core";
import { connection, dataset, datasetVersion } from "@mixto/db";
import { and, eq } from "drizzle-orm";
import type { ColumnClassesInput, DatasetAccessDto, OpenDatasetsDto } from "@/lib/data-access-api";
import type { ApiContext } from "./api";
import {
  connectionAccess,
  type DataAccessDeps,
  type DatasetAccess,
  datasetAccessRevision,
  getDatasetAccess,
  listOpenDatasets,
  type OpenDatasets,
  type OpenDatasetsCursor,
  setDatasetColumnClasses,
  unconfirmedColumns,
} from "./data-access";

/** How many datasets without a policy each page brings. The total is always said. */
export const OPEN_DATASETS_PAGE = 50;

/**
 * The cursor of the list of datasets without a policy, as it travels through the route: opaque for
 * whoever receives it, who only returns it as is to ask for the next page.
 */
const cursorText = (cursor: OpenDatasetsCursor): string =>
  Buffer.from(JSON.stringify([cursor.key, cursor.id]), "utf8").toString("base64url");

function cursorOf(text: string): OpenDatasetsCursor {
  const invalid = () =>
    new AppError("validation_failed", "The page cursor is not valid", {
      details: { reason: "invalid_fields", problems: [{ path: "after", problem: "invalid" }] },
    });
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) throw invalid();
  const [key, id] = parsed;
  if (typeof key !== "string" || typeof id !== "string" || !isUuid(id)) throw invalid();
  return { key, id };
}

const openDto = (open: OpenDatasets): OpenDatasetsDto => ({
  total: open.total,
  datasets: open.datasets,
  next: open.next === null ? null : cursorText(open.next),
});

type PublishedColumns = NonNullable<NonNullable<DatasetAccessDto["published"]>["columns"]>;

/**
 * The columns a version saved. `null` if it saved none (it was published without having measured
 * its result) or if the document is of an app version this one cannot read: in both cases it is not
 * known what the result brings, and the screen says so instead of assuming it.
 */
function columnsOf(definition: unknown): PublishedColumns | null {
  try {
    const columns = datasetDefinitionDocument.parse(definition).value.columns;
    return columns.length === 0
      ? null
      : columns.map(({ name, type, label }) => ({ name, type, label }));
  } catch {
    return null;
  }
}

/** What the sheet says of the dataset's connection; `null` if it reads from other datasets. */
async function connectionSheet(
  deps: DataAccessDeps,
  ctx: ApiContext,
  datasetId: string,
  row: { connectionId: string | null; connectionName: string | null },
): Promise<DatasetAccessDto["connection"]> {
  const { connectionId, connectionName } = row;
  if (connectionId === null || connectionName === null) return null;
  // The same count the engine uses to deny free SQL: there are no two ways of knowing whether a
  // connection has policies.
  const { governed } = await connectionAccess(deps.db, ctx.actor, {
    workspaceId: ctx.workspaceId,
    connectionId,
  });
  const open = await listOpenDatasets(deps, ctx.actor, {
    workspaceId: ctx.workspaceId,
    datasetId,
    limit: OPEN_DATASETS_PAGE,
  });
  return { id: connectionId, name: connectionName, governed, open: openDto(open) };
}

async function sheetOf(
  deps: DataAccessDeps,
  ctx: ApiContext,
  datasetId: string,
  access: DatasetAccess,
): Promise<DatasetAccessDto> {
  const missing = () => new AppError("not_found", "Dataset not found");
  if (!isUuid(datasetId)) throw missing();
  const [row] = await deps.db
    .select({
      connectionId: dataset.connectionId,
      connectionName: connection.name,
      publishedNumber: datasetVersion.number,
      publishedDefinition: datasetVersion.definition,
    })
    .from(dataset)
    // A dataset that reads from others has no connection: its policy holds over its own result.
    .leftJoin(
      connection,
      and(eq(connection.id, dataset.connectionId), eq(connection.workspaceId, dataset.workspaceId)),
    )
    .leftJoin(
      datasetVersion,
      and(
        eq(datasetVersion.id, dataset.publishedVersionId),
        eq(datasetVersion.datasetId, dataset.id),
      ),
    )
    .where(and(eq(dataset.id, datasetId), eq(dataset.workspaceId, ctx.workspaceId)));
  if (!row) throw missing();

  const found = await connectionSheet(deps, ctx, datasetId, row);
  const unconfirmed = await unconfirmedColumns(deps.db, datasetId);

  return {
    revision: datasetAccessRevision(access),
    columns: access.columns.map((rule) => ({ column: rule.column, class: rule.class })),
    rowPolicies: access.rows.length,
    ...(unconfirmed.length === 0 ? {} : { unconfirmed }),
    published:
      row.publishedNumber === null
        ? null
        : { number: row.publishedNumber, columns: columnsOf(row.publishedDefinition) },
    connection: found,
    viewer: {
      seesSensitive: can(ctx.actor, "sensitive_data.view", {
        type: "query",
        workspaceId: ctx.workspaceId,
      }),
    },
  };
}

/** The access sheet of a dataset. Asks for `data_access.manage`. */
export async function datasetAccessSheet(
  deps: DataAccessDeps,
  ctx: ApiContext,
  datasetId: string,
): Promise<DatasetAccessDto> {
  const access = await getDatasetAccess(deps, ctx.actor, {
    workspaceId: ctx.workspaceId,
    datasetId,
  });
  return sheetOf(deps, ctx, datasetId, access);
}

/**
 * Changes the classes of a dataset's columns and returns the sheet as it was left. Asks for
 * `data_access.manage`, and that the saved policy be the one whoever sends the change saw.
 */
export async function changeDatasetColumnClasses(
  deps: DataAccessDeps,
  ctx: ApiContext,
  datasetId: string,
  input: ColumnClassesInput,
): Promise<DatasetAccessDto> {
  const access = await setDatasetColumnClasses(deps, ctx.actor, {
    workspaceId: ctx.workspaceId,
    datasetId,
    columns: input.columns,
    expectedRevision: input.expectedRevision,
    confirm: input.confirm,
    version: input.version,
  });
  return sheetOf(deps, ctx, datasetId, access);
}

/**
 * One more page of the connection datasets still without a policy. `after` is the `next` of the
 * previous page. Asks for `data_access.manage`.
 */
export async function openDatasetsPage(
  deps: DataAccessDeps,
  ctx: ApiContext,
  datasetId: string,
  after: string,
): Promise<OpenDatasetsDto> {
  return openDto(
    await listOpenDatasets(deps, ctx.actor, {
      workspaceId: ctx.workspaceId,
      datasetId,
      limit: OPEN_DATASETS_PAGE,
      after: cursorOf(after),
    }),
  );
}
