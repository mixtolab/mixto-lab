/**
 * El paso del almacén de materialización al formato por conexión (ADR 0064), del lado de la app.
 *
 * Antes, las tablas de archivos eran del espacio: un esquema y un rol por espacio, y una consulta
 * por cualquier conexión de archivos veía las tablas de todas. Ahora cada conexión tiene su lugar.
 * El almacén ya pasa las tablas de una conexión antes de cualquier operación sobre ella; esta
 * tarea de la cola, cada hora, hace lo que queda para cada espacio que todavía tiene su lugar
 * anterior:
 *
 * 1. pasa las tablas que ninguna operación tocó (`legacy.convert`);
 * 2. busca los datasets que se quedan sin correr porque nombran tablas de otra conexión;
 * 3. retira el lugar anterior, si ya no queda nada con dueña ni una tabla con dos copias sin
 *    decidir (`legacy.retire`), y entonces avisa de esos datasets en el registro de la
 *    instalación, una sola vez.
 *
 * Un dataset que juntaba tablas de dos conexiones deja de correr: la base no deja que una lea las
 * de la otra. No se borra ni se cambia. Lo que explica la falla a quien lo ejecuta es la falla
 * misma (el motivo `table_not_in_connection`, con su texto en la pantalla); este aviso es para
 * quien opera la instalación, y sale de un rastreo del texto de la consulta (`namesTable`): puede
 * contar un dataset que nombra otra cosa con el mismo nombre que una tabla. No va al registro de
 * auditoría: la lista de acciones de F1 está cerrada (ADR 0043). Sale una vez en lo normal; el
 * ADR 0064 dice cuándo no ("Qué supone y qué pasa si falla").
 *
 * Todo se puede repetir y cortar: lo que el almacén ya pasó no se pasa de nuevo, y una vuelta que
 * se corta deja cada tabla en un lugar u otro, entera. Dos instancias a la vez tampoco chocan: el
 * almacén se ordena con sus candados, y el aviso sale con la retirada, que hace una sola.
 *
 * Actualizar a esta versión exige detener antes toda instancia con el código anterior (ADR 0064).
 * Si una sigue corriendo y vuelve a aparecer en un espacio ya retirado (su rol existe de nuevo, o
 * escribió en el esquema del espacio), el almacén no toca nada y la tarea termina con error, con
 * el espacio en el registro (`materialization.legacy_reappeared`): lo resuelve quien opera.
 */
import type { ConnectorRegistry } from "@mixto/connectors";
import { AppError, isAppError, type Logger } from "@mixto/core";
import {
  connection,
  type Database,
  dataset,
  datasetDraft,
  datasetVersion,
  materialization,
} from "@mixto/db";
import { LEGACY_REAPPEARED, type LegacyStoreFormat } from "@mixto/platform";
import { and, eq, inArray } from "drizzle-orm";

export const STORE_CONVERSION_KIND = "materialization.convert_shared";

export interface StoreConversionDeps {
  db: Database;
  legacy: LegacyStoreFormat;
  registry: ConnectorRegistry;
  logger: Logger;
}

export interface StoreConversionResult {
  /** Los espacios con su lugar anterior que se miraron. */
  workspaces: number;
  /** Las tablas que pasaron a su conexión en esta vuelta. */
  moved: number;
  /** De esas, las que reemplazaron a una que su conexión ya tenía con ese nombre. */
  replaced: number;
  /** Las que quedaron con dos copias sin poder saber cuál vale: no se tocó ninguna. */
  unsettled: number;
  /** Los espacios cuyo lugar anterior se retiró en esta vuelta. */
  retired: number;
  /** Los que todavía tienen en su lugar anterior tablas con dueña, o con dos copias sin decidir. */
  pending: number;
  /**
   * Los ya retirados donde volvió a aparecer el código anterior: no se tocó nada, y la tarea
   * termina con error (`reappearedFailure`) hasta que quien opera lo resuelva.
   */
  reappeared: number;
  /** Los que fallaron por otra cosa: la vuelta siguiente los intenta de nuevo. */
  failed: number;
  /** Los datasets de los que se avisó: nombran tablas de otra conexión y ya no corren. */
  splitDatasets: number;
}

/** Un dataset que nombra tablas de archivos de otra conexión del espacio. */
export interface SplitDataset {
  datasetId: string;
  connectionId: string;
  /** De cuántas conexiones, además de la suya, nombra tablas. */
  otherConnections: number;
}

/**
 * Lo que la base acepta como nombre sin comillas: empieza con una letra ASCII, un guion bajo o
 * cualquier carácter fuera de ASCII, y sigue con esos, dígitos o `$`. Sin comillas, la base pasa a
 * minúsculas solo las letras ASCII: un nombre con una mayúscula ASCII solo se escribe entre
 * comillas.
 */
const UNQUOTED_NAME = /^[a-z_\u{80}-\u{10FFFF}][a-z0-9_$\u{80}-\u{10FFFF}]*$/u;
/** Lo que sigue siendo parte de un nombre sin comillas (y la comilla, que lo cerraría). */
const NAME_CHAR = String.raw`[A-Za-z0-9_$"\u{80}-\u{10FFFF}]`;

/**
 * Si el texto de una consulta nombra la tabla: entre comillas, tal cual; sin comillas, si el
 * nombre se puede escribir así, sin distinguir mayúsculas y como palabra entera. Puede decir que
 * sí de más (una columna o un alias con el mismo nombre, o una mayúscula fuera de ASCII, que la
 * base no cambia); no dice que no a un nombre escrito tal cual o sin comillas. Lo que no reconoce
 * es un nombre escrito con escapes (`U&"…"`).
 */
export function namesTable(text: string, table: string): boolean {
  if (text.includes(`"${table.replaceAll('"', '""')}"`)) return true;
  if (!UNQUOTED_NAME.test(table)) return false;
  const escaped = table.replaceAll("$", "\\$");
  return new RegExp(`(?<!${NAME_CHAR})${escaped}(?!${NAME_CHAR})`, "iu").test(text);
}

/**
 * Los datasets del espacio que corren sobre el almacén y cuya consulta (la versión publicada o
 * algún borrador) nombra una tabla de otra conexión de archivos. Son los que el formato anterior
 * dejaba correr y el de hoy no.
 */
export async function splitDatasetsOf(
  deps: Pick<StoreConversionDeps, "db" | "registry">,
  workspaceId: string,
): Promise<SplitDataset[]> {
  const tables = await deps.db
    .select({ connectionId: materialization.connectionId, tableName: materialization.tableName })
    .from(materialization)
    .where(eq(materialization.workspaceId, workspaceId));
  if (tables.length === 0) return [];
  // Solo los que corrían sobre el almacén en el formato anterior, el de las tablas por espacio
  // (ADR 0064): los de la familia `tabular`, la única que cargaba entonces. Una conexión de SQL
  // tiene su base y nunca vio estas tablas, y una de API (ADR 0091) llegó cuando cada conexión ya
  // tenía las suyas: nunca tuvo tablas en el lugar del espacio. Se sabe por el conector.
  const onStoreConnectors = new Set(
    deps.registry
      .list()
      .filter((manifest) => manifest.family === "tabular")
      .map((manifest) => manifest.id),
  );
  const datasets = await deps.db
    .select({
      id: dataset.id,
      connectionId: connection.id,
      publishedVersionId: dataset.publishedVersionId,
    })
    .from(dataset)
    // Uno que lee de otros no tiene conexión ni tuvo tablas en el lugar del espacio.
    .innerJoin(connection, eq(connection.id, dataset.connectionId))
    .where(eq(dataset.workspaceId, workspaceId));
  const connections = await connectorsOf(deps.db, workspaceId);
  const onStore = datasets.filter((row) => {
    const connectorId = connections.get(row.connectionId);
    return connectorId !== undefined && onStoreConnectors.has(connectorId);
  });
  if (onStore.length === 0) return [];
  const ids = onStore.map((row) => row.id);
  const texts = new Map<string, string[]>();
  const add = (datasetId: string, text: string) => {
    const list = texts.get(datasetId);
    if (list) list.push(text);
    else texts.set(datasetId, [text]);
  };
  const published = onStore.flatMap((row) =>
    row.publishedVersionId === null ? [] : [row.publishedVersionId],
  );
  if (published.length > 0) {
    const versions = await deps.db
      .select({ datasetId: datasetVersion.datasetId, queryText: datasetVersion.queryText })
      .from(datasetVersion)
      .where(
        and(eq(datasetVersion.workspaceId, workspaceId), inArray(datasetVersion.id, published)),
      );
    for (const version of versions) add(version.datasetId, version.queryText);
  }
  const drafts = await deps.db
    .select({ datasetId: datasetDraft.datasetId, queryText: datasetDraft.queryText })
    .from(datasetDraft)
    .where(and(eq(datasetDraft.workspaceId, workspaceId), inArray(datasetDraft.datasetId, ids)));
  for (const draft of drafts) add(draft.datasetId, draft.queryText);

  const split: SplitDataset[] = [];
  for (const row of onStore) {
    const queries = texts.get(row.id) ?? [];
    const others = new Set<string>();
    for (const table of tables) {
      if (table.connectionId === row.connectionId || others.has(table.connectionId)) continue;
      if (queries.some((text) => namesTable(text, table.tableName))) others.add(table.connectionId);
    }
    if (others.size > 0) {
      split.push({
        datasetId: row.id,
        connectionId: row.connectionId,
        otherConnections: others.size,
      });
    }
  }
  return split;
}

async function connectorsOf(db: Database, workspaceId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: connection.id, connectorId: connection.connectorId })
    .from(connection)
    .where(eq(connection.workspaceId, workspaceId));
  return new Map(rows.map((row) => [row.id, row.connectorId]));
}

/** Una vuelta de la tarea: cada espacio con su lugar anterior, uno por uno. */
export async function convertSharedStore(
  deps: StoreConversionDeps,
  options: { signal?: AbortSignal } = {},
): Promise<StoreConversionResult> {
  const result: StoreConversionResult = {
    workspaces: 0,
    moved: 0,
    replaced: 0,
    unsettled: 0,
    retired: 0,
    pending: 0,
    reappeared: 0,
    failed: 0,
    splitDatasets: 0,
  };
  const workspaces = await deps.legacy.workspaces();
  for (const workspaceId of workspaces) {
    if (options.signal?.aborted) break;
    result.workspaces += 1;
    try {
      const converted = await deps.legacy.convert(workspaceId);
      result.moved += converted.moved;
      result.replaced += converted.replaced;
      result.unsettled += converted.unsettled;
      // Se busca antes de retirar: si la búsqueda falla, no se retira, y la vuelta siguiente
      // vuelve a buscar. Retirado el lugar, el espacio ya no se mira de nuevo.
      const split = await splitDatasetsOf(deps, workspaceId);
      const retirement = await deps.legacy.retire(workspaceId);
      if (!retirement.retired) {
        result.pending += 1;
        continue;
      }
      result.retired += 1;
      // Entre dos instancias que retiran a la vez, avisa la que quitó el lugar.
      if (!retirement.removed) continue;
      for (const each of split) {
        deps.logger.warn("materialization.dataset_split", { workspaceId, ...each });
      }
      result.splitDatasets += split.length;
    } catch (error) {
      if (isAppError(error) && error.details.reason === LEGACY_REAPPEARED) {
        // Una instancia con el código anterior sigue corriendo: las dos copias quedan como están.
        result.reappeared += 1;
        deps.logger.error("materialization.legacy_reappeared", {
          workspaceId,
          role: error.details.role,
          tables: error.details.tables,
        });
        continue;
      }
      result.failed += 1;
      deps.logger.error("materialization.convert_shared_failed", { workspaceId, error });
    }
  }
  return result;
}

/**
 * El error con que termina la tarea si en algún espacio volvió a aparecer el código anterior: así
 * queda fallida en la cola y en el registro (`jobs.run_failed`), cada vez, hasta que se resuelva.
 */
export function reappearedFailure(result: StoreConversionResult): AppError | undefined {
  if (result.reappeared === 0) return undefined;
  return new AppError(
    "conflict",
    "An instance with the previous store format is still running: stop it before this version runs",
    { details: { reason: LEGACY_REAPPEARED, workspaces: result.reappeared } },
  );
}
