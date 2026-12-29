/**
 * The folder of a file destination. It is written in a working folder of its own, next to the
 * requested one, and only at the end does it take its name. A cut run does not leave a half folder
 * with the good name. If two runs ask for the same folder, the system lets only one take it: the
 * other fails and deletes its own.
 */
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Manifest } from "./generate";
import { TABLE_NAMES, type TableName } from "./schema";

export const MANIFEST_FILE = "manifest.json";

export interface FolderOptions {
  /** The tables that are written. By default, all. The manifest always speaks of all. */
  readonly tables?: readonly TableName[];
  /** Runs with the working folder already created and before generating. */
  readonly onStart?: () => Promise<void>;
}

async function isTaken(directory: string): Promise<boolean> {
  try {
    return (await readdir(directory)).length > 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** `fill` writes the files in the working folder and returns the manifest. */
export async function writeFolder(
  directory: string,
  options: FolderOptions,
  fill: (work: string, tables: ReadonlySet<TableName>) => Promise<Manifest>,
): Promise<Manifest> {
  const target = resolve(directory);
  const taken = (): Error => new Error(`La carpeta ${target} ya tiene contenido: no se toca`);
  if (await isTaken(target)) throw taken();
  await mkdir(dirname(target), { recursive: true });
  const work = await mkdtemp(join(dirname(target), `.${basename(target)}.parcial-`));
  try {
    await options.onStart?.();
    const manifest = await fill(work, new Set(options.tables ?? TABLE_NAMES));
    await writeFile(join(work, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
    try {
      await rename(work, target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOTEMPTY" || code === "EEXIST") throw taken();
      throw error;
    }
    return manifest;
  } finally {
    // After the rename it no longer exists, and there is nothing to delete.
    await rm(work, { recursive: true, force: true });
  }
}
