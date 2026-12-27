/**
 * La carpeta de un destino de archivos. Se escribe en una carpeta de trabajo propia, al lado de
 * la pedida, y recién al final toma su nombre. Una corrida cortada no deja una carpeta a medias
 * con el nombre bueno. Si dos corridas piden la misma carpeta, el sistema deja que la tome una
 * sola: la otra falla y borra lo suyo.
 */
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Manifest } from "./generate";
import { TABLE_NAMES, type TableName } from "./schema";

export const MANIFEST_FILE = "manifest.json";

export interface FolderOptions {
  /** Las tablas que se escriben. Por omisión, todas. El manifiesto habla siempre de todas. */
  readonly tables?: readonly TableName[];
  /** Corre con la carpeta de trabajo ya creada y antes de generar. */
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

/** `fill` escribe los archivos en la carpeta de trabajo y devuelve el manifiesto. */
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
    // Después del cambio de nombre ya no existe, y no hay nada que borrar.
    await rm(work, { recursive: true, force: true });
  }
}
