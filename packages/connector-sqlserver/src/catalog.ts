/**
 * El catálogo: las tablas y vistas de la base de la conexión que la cuenta puede leer, con las
 * columnas que puede leer. Sale de las vistas de sistema (`sys`), y los permisos los decide el
 * servidor (`HAS_PERMS_BY_NAME`).
 *
 * Se pregunta por la tabla y no por cada columna, que en una base de miles de tablas es lo que más
 * tarda (ADR 0279): el servidor dice que una se puede leer solo si se pueden leer todas sus
 * columnas. Columna por columna, solo en las que no y que tienen algún permiso de columna anotado, o
 * en todas las que no si la cuenta no ve sus permisos.
 */
import type { Catalog, CatalogResource, ColumnInfo, CommonType } from "@mixto/connectors";
import type { Connection } from "@mixto/source-kit/tds";
import { HIDDEN_PERMISSIONS } from "./access";
import { ownQuery } from "./connection";

const NAME = "QUOTENAME(s.name) + N'.' + QUOTENAME(o.name)";

/** ¿Puede leer la tabla entera? Con una sola columna negada, el servidor contesta que no. */
const READABLE_TABLE = `HAS_PERMS_BY_NAME(${NAME}, 'OBJECT', 'SELECT') = 1`;

/**
 * ¿Puede leer esta columna? El nombre de la columna va citado: sin eso, uno con punto, corchete o
 * comilla se lee como otra cosa y la columna se pierde.
 */
const READABLE_COLUMN = `HAS_PERMS_BY_NAME(${NAME}, 'OBJECT', 'SELECT', QUOTENAME(c.name), 'COLUMN') = 1`;

/**
 * ¿Puede leer la tabla `o` del esquema `s`, entera o alguna columna? Si no la lee entera pero sí una
 * columna, hay un permiso de columna, dado o negado, a la cuenta o a uno de sus roles. Mirarlos
 * primero evita preguntar por cada columna de cada tabla que ve y no puede leer. Si la cuenta no
 * alcanza a verlos, no se sabe cuáles son y se pregunta por todas.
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

/** De cuántas tablas se piden las columnas a la vez: con miles, la lista de números no le cabe. */
const TABLES_AT_ONCE = 1000;

/**
 * Las columnas de unas tablas: todas si se leen enteras (`whole`), y si no, las que se pueden leer.
 * `ids` son números que dio el propio servidor y ya se revisaron.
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

/** Las tablas en tandas, las que se leen enteras aparte de las que se leen en parte. */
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
