/**
 * Familia de archivos: un CSV por tabla y el manifiesto. Un nulo es un campo vacío y un texto
 * vacío va entre comillas (`""`), como lo distingue el conector de archivos. Cómo se escribe la
 * carpeta, en `folder.ts`.
 */
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config";
import { type FolderOptions, writeFolder } from "./folder";
import { generate, type Manifest } from "./generate";
import { type Row, TABLES, type Value } from "./schema";

function csvField(value: Value): string {
  if (value === null) return "";
  const text = String(value);
  if (text === "" || /[",\r\n\t]|^\s|\s$/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export const csvLine = (row: Row): string => `${row.map(csvField).join(",")}\n`;

export function writeCsv(
  config: Config,
  directory: string,
  options: FolderOptions = {},
): Promise<Manifest> {
  return writeFolder(directory, options, async (work, tables) => {
    for (const name of tables) {
      await writeFile(join(work, `${name}.csv`), csvLine(TABLES[name].columns.map((c) => c.name)));
    }
    return generate(config, {
      async write(table, rows) {
        if (!tables.has(table)) return;
        await appendFile(join(work, `${table}.csv`), rows.map(csvLine).join(""));
      },
    });
  });
}
