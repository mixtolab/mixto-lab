/**
 * El catálogo: las tablas y vistas de la base de la conexión que la cuenta puede leer, con las
 * columnas que puede leer. Sale de las vistas de sistema (`sys`), y los permisos los decide el
 * servidor (`HAS_PERMS_BY_NAME`).
 */
import type { Catalog, CatalogResource, ColumnInfo, CommonType } from "@mixto/connectors";
import type { Connection } from "@mixto/source-kit/tds";
import { ownQuery } from "./connection";

const NAME = "QUOTENAME(s.name) + N'.' + QUOTENAME(o.name)";

/**
 * ¿Puede leer esta columna? Por la tabla entera o por la columna. El nombre de la columna va
 * citado: sin eso, uno con punto, corchete o comilla se lee como otra cosa y la columna se pierde.
 */
export const READABLE_COLUMN = `HAS_PERMS_BY_NAME(${NAME}, 'OBJECT', 'SELECT', QUOTENAME(c.name), 'COLUMN') = 1`;

function resourcesSql(limit: number): string {
  return `
SELECT TOP (${limit}) o.object_id, s.name, o.name, o.type,
  (SELECT SUM(p.rows) FROM sys.partitions p
   WHERE p.object_id = o.object_id AND p.index_id IN (0, 1)),
  (SELECT CAST(e.value AS nvarchar(4000)) FROM sys.extended_properties e
   WHERE e.class = 1 AND e.major_id = o.object_id AND e.minor_id = 0 AND e.name = N'MS_Description')
FROM sys.objects o
JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0
  AND EXISTS (SELECT 1 FROM sys.columns c WHERE c.object_id = o.object_id AND ${READABLE_COLUMN})
ORDER BY s.name, o.name`;
}

/** `ids` son números que dio el propio servidor y ya se revisaron. */
function columnsSql(ids: readonly number[]): string {
  return `
SELECT c.object_id, c.name,
  TYPE_NAME(CASE WHEN c.system_type_id = 240 THEN c.user_type_id ELSE c.system_type_id END),
  CAST(c.max_length AS int), CAST(c.precision AS int), CAST(c.scale AS int), c.is_nullable
FROM sys.columns c
JOIN sys.objects o ON o.object_id = c.object_id
JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE c.object_id IN (${ids.join(", ")}) AND ${READABLE_COLUMN}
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

/** El tipo común de una columna del catálogo: el mismo que da su resultado (`values.ts`). */
export function commonTypeOfColumn(typeName: string): CommonType {
  return TYPE_BY_NAME.get(typeName.toLowerCase()) ?? "text";
}

/** El tipo como se escribe en la fuente: `nvarchar(50)`, `decimal(18,2)`. */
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
  // Las letras de `nchar` y `nvarchar` ocupan dos bytes.
  if (name === "nchar" || name === "nvarchar") {
    return `${name}(${maxLength < 0 ? "max" : maxLength / 2})`;
  }
  return name;
}

function kindOf(objectType: string): CatalogResource["kind"] {
  return objectType.trim() === "V" ? "view" : "table";
}

export async function readCatalog(connection: Connection, maxResources: number): Promise<Catalog> {
  const limit = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(maxResources)) + 1;
  const found = await ownQuery(connection, resourcesSql(limit));
  const truncated = found.length >= limit;
  const rows = found.slice(0, limit - 1);
  const columns = new Map<number, ColumnInfo[]>();
  const ids = rows.map((row) => Number(row[0])).filter((id) => Number.isSafeInteger(id));
  if (ids.length > 0) {
    for (const row of await ownQuery(connection, columnsSql(ids))) {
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
    // `SUM` de `bigint` llega como texto. De una vista no hay filas que contar.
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
