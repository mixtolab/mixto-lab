/**
 * The catalog: the tables and views of the connection's database that the account can read, with the
 * columns it can read. It comes from the system views (`sys`), and permissions are decided by the
 * server (`HAS_PERMS_BY_NAME`).
 *
 * The table is asked about and not each column, which in a database of thousands of tables is what
 * takes longest (ADR 0279): the server says one can be read only if all its columns can be read.
 * Column by column, only on the ones that cannot and have some column permission noted, or on all
 * the ones that cannot if the account does not see its permissions.
 */
import type { Catalog, CatalogResource, ColumnInfo, CommonType } from "@mixto/connectors";
import type { Connection } from "@mixto/source-kit/tds";
import { HIDDEN_PERMISSIONS } from "./access";
import { ownQuery } from "./connection";

const NAME = "QUOTENAME(s.name) + N'.' + QUOTENAME(o.name)";

/** Can it read the whole table? With a single column denied, the server answers no. */
const READABLE_TABLE = `HAS_PERMS_BY_NAME(${NAME}, 'OBJECT', 'SELECT') = 1`;

/**
 * Can it read this column? The column name goes quoted: without that, one with a dot, a bracket or
 * a quote is read as something else and the column is lost.
 */
const READABLE_COLUMN = `HAS_PERMS_BY_NAME(${NAME}, 'OBJECT', 'SELECT', QUOTENAME(c.name), 'COLUMN') = 1`;

/**
 * Can it read the table `o` of schema `s`, whole or some column? If it does not read it whole but
 * does read a column, there is a column permission, granted or denied, to the account or one of its
 * roles. Looking at them first avoids asking about each column of each table it sees and cannot
 * read. If the account does not get to see them, it is not known which they are and all are asked
 * about.
 */
export const READABLE_RESOURCE = `(${READABLE_TABLE} OR (
  (EXISTS (SELECT 1 FROM sys.database_permissions p
      WHERE p.class = 1 AND p.major_id = o.object_id AND p.minor_id <> 0)
    OR ${HIDDEN_PERMISSIONS})
  AND EXISTS (SELECT 1 FROM sys.columns c WHERE c.object_id = o.object_id AND ${READABLE_COLUMN})))`;

function resourcesSql(limit: number): string {
  return `
SELECT TOP (${limit}) o.object_id, s.name, o.name, o.type,
  (SELECT SUM(p.rows) FROM sys.partitions p
   WHERE p.object_id = o.object_id AND p.index_id IN (0, 1)),
  (SELECT CAST(e.value AS nvarchar(4000)) FROM sys.extended_properties e
   WHERE e.class = 1 AND e.major_id = o.object_id AND e.minor_id = 0 AND e.name = N'MS_Description'),
  CASE WHEN ${READABLE_TABLE} THEN 1 ELSE 0 END
FROM sys.objects o
JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0 AND ${READABLE_RESOURCE}
ORDER BY s.name, o.name`;
}

/**
 * Of how many tables the columns are requested at once: with thousands, the list of numbers does
 * not fit.
 */
const TABLES_AT_ONCE = 1000;

/**
 * The columns of some tables: all if they are read whole (`whole`), and if not, those that can be
 * read. `ids` are numbers the server itself gave and were already checked.
 */
function columnsSql(ids: readonly number[], whole: boolean): string {
  const [joins, readable] = whole
    ? ["", ""]
    : [
        `JOIN sys.objects o ON o.object_id = c.object_id
JOIN sys.schemas s ON s.schema_id = o.schema_id`,
        `AND ${READABLE_COLUMN}`,
      ];
  return `
SELECT c.object_id, c.name,
  TYPE_NAME(CASE WHEN c.system_type_id = 240 THEN c.user_type_id ELSE c.system_type_id END),
  CAST(c.max_length AS int), CAST(c.precision AS int), CAST(c.scale AS int), c.is_nullable
FROM sys.columns c
${joins}
WHERE c.object_id IN (${ids.join(", ")}) ${readable}
ORDER BY c.object_id, c.column_id`;
}

const TYPE_BY_NAME: ReadonlyMap<string, CommonType> = new Map<string, CommonType>([
  ["tinyint", "integer"],
  ["smallint", "integer"],
  ["int", "integer"],
  ["bigint", "integer"],
  ["decimal", "decimal"],
  ["numeric", "decimal"],
  ["money", "decimal"],
  ["smallmoney", "decimal"],
  ["float", "float"],
  ["real", "float"],
  ["bit", "boolean"],
  ["date", "date"],
  ["time", "time"],
  ["datetime", "datetime"],
  ["datetime2", "datetime"],
  ["smalldatetime", "datetime"],
  ["datetimeoffset", "datetime"],
  ["json", "json"],
  ["binary", "binary"],
  ["varbinary", "binary"],
  ["image", "binary"],
  ["timestamp", "binary"],
  ["geography", "binary"],
  ["geometry", "binary"],
  ["hierarchyid", "binary"],
]);

/** The common type of a catalog column: the same its result gives (`values.ts`). */
export function commonTypeOfColumn(typeName: string): CommonType {
  return TYPE_BY_NAME.get(typeName.toLowerCase()) ?? "text";
}

/** The type as written in the source: `nvarchar(50)`, `decimal(18,2)`. */
export function sourceTypeOf(
  name: string,
  maxLength: number,
  precision: number,
  scale: number,
): string {
  if (name === "decimal" || name === "numeric") return `${name}(${precision},${scale})`;
  if (name === "time" || name === "datetime2" || name === "datetimeoffset") {
    return `${name}(${scale})`;
  }
  if (["char", "varchar", "binary", "varbinary"].includes(name)) {
    return `${name}(${maxLength < 0 ? "max" : maxLength})`;
  }
  // The letters of `nchar` and `nvarchar` take up two bytes.
  if (name === "nchar" || name === "nvarchar") {
    return `${name}(${maxLength < 0 ? "max" : maxLength / 2})`;
  }
  return name;
}

function kindOf(objectType: string): CatalogResource["kind"] {
  return objectType.trim() === "V" ? "view" : "table";
}

/** The tables in batches, those read whole apart from those read in part. */
function batchesOf(
  rows: readonly (readonly unknown[])[],
): { readonly ids: readonly number[]; readonly whole: boolean }[] {
  return [true, false].flatMap((whole) => {
    const ids = rows
      .filter((row) => (row[6] === 1) === whole)
      .map((row) => Number(row[0]))
      .filter((id) => Number.isSafeInteger(id));
    return Array.from({ length: Math.ceil(ids.length / TABLES_AT_ONCE) }, (_, at) => ({
      ids: ids.slice(at * TABLES_AT_ONCE, (at + 1) * TABLES_AT_ONCE),
      whole,
    }));
  });
}

export async function readCatalog(connection: Connection, maxResources: number): Promise<Catalog> {
  const limit = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(maxResources)) + 1;
  const found = await ownQuery(connection, resourcesSql(limit));
  const truncated = found.length >= limit;
  const rows = found.slice(0, limit - 1);
  const columns = new Map<number, ColumnInfo[]>();
  for (const { ids, whole } of batchesOf(rows)) {
    for (const row of await ownQuery(connection, columnsSql(ids, whole))) {
      const [id, name, type, maxLength, precision, scale, nullable] = row;
      const list = columns.get(Number(id)) ?? [];
      const typeName = String(type ?? "");
      list.push({
        name: String(name),
        type: commonTypeOfColumn(typeName),
        sourceType: sourceTypeOf(typeName, Number(maxLength), Number(precision), Number(scale)),
        nullable: nullable === true,
      });
      columns.set(Number(id), list);
    }
  }
  const resources: CatalogResource[] = rows.map((row) => {
    const [id, schema, table, objectType, count, comment] = row;
    const description = typeof comment === "string" ? comment : "";
    // `SUM` of `bigint` arrives as text. A view has no rows to count.
    const estimated = count === null || count === undefined ? undefined : Number(count);
    return {
      path: [String(schema), String(table)],
      kind: kindOf(String(objectType)),
      columns: columns.get(Number(id)) ?? [],
      ...(description === "" ? {} : { description }),
      ...(estimated !== undefined && Number.isSafeInteger(estimated) && estimated >= 0
        ? { rowCount: estimated }
        : {}),
    };
  });
  return { resources, truncated };
}
