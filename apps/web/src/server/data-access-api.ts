/**
 * Lo que hace la ruta del acceso a datos de un dataset, sin la parte de HTTP (ADR 0273): arma la
 * ficha que ve quien administra el acceso y pasa el cambio de las clases de columna al servicio
 * (`data-access.ts`), que es quien pide el permiso, cuida que dos cambios no se pisen y deja la
 * auditoría.
 *
 * La ficha trae, además de las clases guardadas, lo que hace falta para elegir sabiendo qué pasa:
 * - Las columnas que guardó la versión publicada. La política nombra columnas del resultado, y si
 *   nombra una que el resultado no trae el motor no entrega nada (ADR 0032, regla 6).
 * - Si la conexión ya tiene alguna política. La primera cambia quién puede escribir SQL libre
 *   contra ella y publicar, mover o borrar sus datasets.
 * - Los demás datasets publicados de la conexión que no tienen ninguna política: siguen
 *   entregando todas sus columnas, también si leen la misma tabla.
 *
 * Los nombres de las columnas no son datos (ADR 0032): la ficha no trae ningún valor.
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
} from "./data-access";

/** Cuántos datasets sin política trae cada página. El total se dice siempre. */
export const OPEN_DATASETS_PAGE = 50;

/**
 * El cursor de la lista de datasets sin política, como viaja por la ruta: opaco para quien lo
 * recibe, que solo lo devuelve tal cual para pedir la página que sigue.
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
 * Las columnas que guardó una versión. `null` si no guardó ninguna (se publicó sin haber medido
 * su resultado) o si el documento es de una versión de la app que esta no sabe leer: en los dos
 * casos no se sabe qué trae el resultado, y la pantalla lo dice en vez de suponerlo.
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

/** Lo que la ficha dice de la conexión del dataset; `null` si lee de otros datasets. */
async function connectionSheet(
  deps: DataAccessDeps,
  ctx: ApiContext,
  datasetId: string,
  row: { connectionId: string | null; connectionName: string | null },
): Promise<DatasetAccessDto["connection"]> {
  const { connectionId, connectionName } = row;
  if (connectionId === null || connectionName === null) return null;
  // La misma cuenta que usa el motor para negar el SQL libre: no hay dos formas de saber si una
  // conexión tiene políticas.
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
    // Un dataset que lee de otros no tiene conexión: su política vale sobre su propio resultado.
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

  return {
    revision: datasetAccessRevision(access),
    columns: access.columns,
    rowPolicies: access.rows.length,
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

/** La ficha del acceso de un dataset. Pide `data_access.manage`. */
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
 * Cambia las clases de las columnas de un dataset y devuelve la ficha como quedó. Pide
 * `data_access.manage`, y que la política guardada sea la que vio quien manda el cambio.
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
  });
  return sheetOf(deps, ctx, datasetId, access);
}

/**
 * Una página más de los datasets de la conexión que siguen sin política. `after` es el `next` de
 * la página anterior. Pide `data_access.manage`.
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
