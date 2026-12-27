/**
 * Archivos JSON: por tabla, un `.ndjson` (un objeto por línea, que es lo que piden los cargadores
 * masivos de las bodegas y de las bases de documentos) y un `.schema.json` con el nombre, el tipo
 * y si admite nulo cada columna, en la forma que lee `bq load`. Los decimales van como texto, para
 * no pasar por coma flotante.
 */
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config";
import { type FolderOptions, writeFolder } from "./folder";
import { generate, type Manifest } from "./generate";
import { type ColumnType, type Row, TABLES, type TableName } from "./schema";

const WAREHOUSE_TYPES: Record<ColumnType, string> = {
  text: "STRING",
  integer: "INT64",
  decimal: "NUMERIC",
  numeric: "NUMERIC",
  boolean: "BOOL",
  date: "DATE",
  datetime: "TIMESTAMP",
};

export function warehouseSchema(table: TableName): { name: string; type: string; mode: string }[] {
  return TABLES[table].columns.map((column) => ({
    name: column.name,
    type: WAREHOUSE_TYPES[column.type],
    mode: column.nullable ? "NULLABLE" : "REQUIRED",
  }));
}

export function jsonLine(table: TableName, row: Row): string {
  const { columns } = TABLES[table];
  return `${JSON.stringify(Object.fromEntries(columns.map((c, i) => [c.name, row[i] ?? null])))}\n`;
}

export function writeJson(
  config: Config,
  directory: string,
  options: FolderOptions = {},
): Promise<Manifest> {
  return writeFolder(directory, options, async (work, tables) => {
    for (const name of tables) {
      await writeFile(join(work, `${name}.ndjson`), "");
      await writeFile(
        join(work, `${name}.schema.json`),
        `${JSON.stringify(warehouseSchema(name), null, 2)}\n`,
      );
    }
    return generate(config, {
      async write(table, rows) {
        if (!tables.has(table)) return;
        const lines = rows.map((row) => jsonLine(table, row)).join("");
        await appendFile(join(work, `${table}.ndjson`), lines);
      },
    });
  });
}
