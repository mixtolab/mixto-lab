/**
 * Files in a disk folder. It works in server mode with persistent disk; the configuration prevents
 * using it in serverless mode.
 *
 * Each write goes first to a temporary file inside the same root folder and is then renamed:
 * whoever reads sees the previous file or the new one, never a half-written one. The temporaries
 * live in `.tmp`, which no key can name because it starts with a dot. If the process crashes
 * halfway through a write, its temporary stays there until cleanup deletes it (`prune`); the backup
 * does not copy it.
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
    // The key rules already prevent getting out of the root; this checks it again.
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
        // Another process deleted it between reading the folder and looking at it.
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
          // A write that finished just now already renamed its temporary.
          if (errorCode(error) === "ENOENT") return undefined;
          throw error;
        });
        // A recent temporary may be a write still in progress: it is not touched.
        if (!info || info.mtime >= before) continue;
        await rm(full, { force: true, recursive: true });
        removed += 1;
      }
      return removed;
    },
  };
}
