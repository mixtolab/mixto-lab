/**
 * Archivos en una carpeta del disco. Sirve en modo servidor con disco persistente; la
 * configuración impide usarlo en modo serverless.
 *
 * Cada escritura va primero a un archivo temporal dentro de la misma carpeta raíz y después
 * se renombra: quien lee ve el archivo anterior o el nuevo, nunca uno a medias. Los temporales
 * viven en `.tmp`, que ninguna clave puede nombrar porque empieza con punto. Si el proceso se
 * cae a mitad de una escritura, su temporal queda ahí hasta que la limpieza lo borra
 * (`prune`); el respaldo no lo copia.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { assertFileKey, assertFolder, type FileInfo, type FileStore, isFileKey } from "./types";

const TMP = ".tmp";

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

export function createDiskFileStore(dir: string): FileStore {
  const root = resolve(dir);

  const pathOf = (key: string) => {
    const path = resolve(root, ...key.split("/"));
    // Las reglas de la clave ya impiden salir de la raíz; esto lo comprueba otra vez.
    if (!path.startsWith(root + sep)) throw new Error(`File key escapes the store: ${key}`);
    return path;
  };

  async function walk(folder: string, prefix: string, out: FileInfo[]): Promise<void> {
    let names: string[];
    try {
      names = await readdir(folder);
    } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return;
      throw error;
    }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const full = join(folder, name);
      const info = await stat(full).catch((error: unknown) => {
        // Otro proceso lo borró entre leer la carpeta y mirarlo.
        if (errorCode(error) === "ENOENT") return undefined;
        throw error;
      });
      if (!info) continue;
      const key = `${prefix}${name}`;
      if (info.isDirectory()) await walk(full, `${key}/`, out);
      else if (info.isFile() && isFileKey(key)) out.push({ key, size: info.size });
    }
  }

  return {
    async put(key, body) {
      assertFileKey(key);
      const target = pathOf(key);
      const tmpDir = join(root, TMP);
      await mkdir(tmpDir, { recursive: true });
      await mkdir(resolve(target, ".."), { recursive: true });
      const tmp = join(tmpDir, randomUUID());
      try {
        await writeFile(tmp, body);
        await rename(tmp, target);
      } catch (error) {
        await rm(tmp, { force: true });
        throw error;
      }
    },

    async get(key) {
      assertFileKey(key);
      try {
        return new Uint8Array(await readFile(pathOf(key)));
      } catch (error) {
        if (errorCode(error) === "ENOENT") return undefined;
        throw error;
      }
    },

    async delete(key) {
      assertFileKey(key);
      await rm(pathOf(key), { force: true });
    },

    async list(folder) {
      const prefix = assertFolder(folder);
      const out: FileInfo[] = [];
      await walk(
        prefix === "" ? root : resolve(root, ...prefix.slice(0, -1).split("/")),
        prefix,
        out,
      );
      return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    },

    async prune(before) {
      const tmpDir = join(root, TMP);
      let names: string[];
      try {
        names = await readdir(tmpDir);
      } catch (error) {
        if (errorCode(error) === "ENOENT") return 0;
        throw error;
      }
      let removed = 0;
      for (const name of names) {
        const full = join(tmpDir, name);
        const info = await stat(full).catch((error: unknown) => {
          // Una escritura que terminó justo ahora ya renombró su temporal.
          if (errorCode(error) === "ENOENT") return undefined;
          throw error;
        });
        // Un temporal reciente puede ser una escritura que sigue en curso: no se toca.
        if (!info || info.mtime >= before) continue;
        await rm(full, { force: true, recursive: true });
        removed += 1;
      }
      return removed;
    },
  };
}
