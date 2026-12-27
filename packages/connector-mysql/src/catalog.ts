/**
 * El catálogo: las tablas y vistas de la base de la conexión que la credencial puede leer, con las
 * columnas que puede leer. Sale de `information_schema`, que ya filtra por permisos.
 */
import type { Catalog, CatalogResource, ColumnInfo, CommonType } from "@mixto/connectors";
import type { Connection } from "mysql2";
import { ownExecute, ownQuery } from "./connection";

/** El texto de una celda de `information_schema`, que algunos servidores mandan como bytes. */
function textOf(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  return cell instanceof Uint8Array ? Buffer.from(cell).toString("utf8") : String(cell);
}

/** Una columna de la que se puede leer. */
const READABLE = "find_in_set('select', privileges) > 0";

function resourcesSql(limit: number): string {
  return `
select table_schema, table_name, table_type, table_rows, table_comment
from information_schema.tables
where table_schema = database() and table_name in (
  select table_name from information_schema.columns
  where table_schema = database() and ${READABLE})
order by table_name
limit ${limit}`;
}

function columnsSql(tables: number): string {
  return `
select table_name, column_name, data_type, column_type, is_nullable
from information_schema.columns
where table_schema = database() and table_name in (${Array(tables).fill("?").join(",")})
  and ${READABLE}
order by table_name, ordinal_position`;
}

/** MariaDB guarda JSON como texto con una restricción `json_valid` sobre la columna. */
const MARIADB_JSON_SQL = `
select table_name, constraint_name, check_clause
from information_schema.check_constraints
where constraint_schema = database() and level = 'Column'`;

const TYPE_BY_NAME: ReadonlyMap<string, CommonType> = new Map<string, CommonType>([
  ["tinyint", "integer"],
  ["smallint", "integer"],
  ["mediumint", "integer"],
  ["int", "integer"],
  ["bigint", "integer"],
  ["year", "integer"],
  ["decimal", "decimal"],
  ["float", "float"],
  ["double", "float"],
  ["date", "date"],
  ["datetime", "datetime"],
  ["timestamp", "datetime"],
  ["json", "json"],
  ["binary", "binary"],
  ["varbinary", "binary"],
  ["tinyblob", "binary"],
  ["blob", "binary"],
  ["mediumblob", "binary"],
  ["longblob", "binary"],
  ["geometry", "binary"],
  ["point", "binary"],
  ["linestring", "binary"],
  ["polygon", "binary"],
  ["multipoint", "binary"],
  ["multilinestring", "binary"],
  ["multipolygon", "binary"],
  ["geometrycollection", "binary"],
  ["geomcollection", "binary"],
  ["vector", "binary"],
]);

/** El tipo común de una columna del catálogo: el mismo que da su resultado (`values.ts`). */
export function commonTypeOfColumn(dataType: string, columnType: string): CommonType {
  if (dataType === "bit") return columnType === "bit(1)" ? "boolean" : "binary";
  // Lo demás es texto, también `time`: una duración de hasta ±838 horas.
  return TYPE_BY_NAME.get(dataType) ?? "text";
}

function kindOf(tableType: string): CatalogResource["kind"] {
  if (tableType === "BASE TABLE" || tableType === "SYSTEM VERSIONED") return "table";
  if (tableType === "VIEW" || tableType === "SYSTEM VIEW") return "view";
  return "other";
}

async function mariadbJsonColumns(connection: Connection): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  for (const row of await ownQuery(connection, MARIADB_JSON_SQL)) {
    const [table, column, clause] = row.map(textOf);
    const quoted = `\`${(column ?? "").replaceAll("`", "``")}\``;
    if (clause === `json_valid(${quoted})`) found.add(JSON.stringify([table, column]));
  }
  return found;
}

export async function readCatalog(
  connection: Connection,
  maxResources: number,
  mariadb: boolean,
): Promise<Catalog> {
  const limit = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(maxResources)) + 1;
  const found = await ownQuery(connection, resourcesSql(limit));
  const truncated = found.length >= limit;
  const rows = found.slice(0, limit - 1);
  const columns = new Map<string, ColumnInfo[]>();
  if (rows.length > 0) {
    const names = rows.map((row) => textOf(row[1]));
    const json = mariadb ? await mariadbJsonColumns(connection) : new Set<string>();
    for (const row of await ownExecute(connection, columnsSql(names.length), names)) {
      const [table = "", name = "", dataType = "", columnType = "", nullable = ""] =
        row.map(textOf);
      const list = columns.get(table) ?? [];
      list.push({
        name,
        type: json.has(JSON.stringify([table, name]))
          ? "json"
          : commonTypeOfColumn(dataType.toLowerCase(), columnType.toLowerCase()),
        sourceType: columnType,
        nullable: nullable === "YES",
      });
      columns.set(table, list);
    }
  }
  const resources: CatalogResource[] = rows.map((row) => {
    const [schema, table, tableType] = [textOf(row[0]), textOf(row[1]), textOf(row[2])];
    const kind = kindOf(tableType);
    const estimated = row[3] === null || row[3] === undefined ? undefined : Number(row[3]);
    // De una vista, el comentario que da el servidor es la palabra `VIEW`.
    const description = kind === "table" ? textOf(row[4]) : "";
    return {
      path: [schema, table],
      kind,
      columns: columns.get(table) ?? [],
      ...(description === "" ? {} : { description }),
      ...(estimated !== undefined && Number.isSafeInteger(estimated) && estimated >= 0
        ? { rowCount: estimated }
        : {}),
    };
  });
  return { resources, truncated };
}
