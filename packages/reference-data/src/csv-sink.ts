/**
 * File family: one CSV per table and the manifest. A null is an empty field and an empty text goes
 * in quotes (`""`), as the file connector tells them apart. How the folder is written, in
 * `folder.ts`.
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
