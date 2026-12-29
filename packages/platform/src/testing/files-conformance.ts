/**
 * Conformance suite of the file store. Every implementation runs it with
 * `describeFileStoreConformance` and must pass it completely.
 */
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { FileStore } from "../files/types";

export interface FileStoreUnderTest {
  /** An empty store. */
  store: FileStore;
  /** Another store on the same place, as another instance of the app would see it. */
  sibling?: () => FileStore;
  cleanup?: () => Promise<void>;
}

/** A folder of 100 characters with its `/`. */
const FOLDER_100 = `${"a".repeat(100)}/`;
const bytes = (text: string) => new TextEncoder().encode(text);

export function describeFileStoreConformance(
  name: string,
  create: () => Promise<FileStoreUnderTest>,
): void {
  describe(`archivos ${name}: conformidad`, () => {
    let current: FileStoreUnderTest | undefined;
    const open = async () => {
      current = await create();
      return current;
    };
    afterEach(async () => {
      await current?.cleanup?.();
      current = undefined;
    });

    it("un archivo que no existe devuelve undefined", async () => {
      const { store } = await open();
      expect(await store.get("nada.txt")).toBeUndefined();
      expect(await store.get("carpeta/nada.txt")).toBeUndefined();
    });

    // Saves, reads and compares a 3 MB file (on disk or over the network): with the machine loaded
    // it passes the 5 s of the other tests, without anything being hung.
    it("devuelve los mismos bytes que se guardaron", { timeout: 30_000 }, async () => {
      const { store } = await open();
      const all = Uint8Array.from({ length: 256 }, (_, i) => i);
      const big = new Uint8Array(randomBytes(3 * 1024 * 1024));
      await store.put("binario.bin", all);
      await store.put("vacio.txt", new Uint8Array());
      await store.put("grande/archivo.bin", big);
      expect(await store.get("binario.bin")).toEqual(all);
      expect(await store.get("vacio.txt")).toEqual(new Uint8Array());
      // With `toEqual`, comparing 3 million bytes one by one cost some 250 ms of processor here,
      // and several seconds in the automatic check; with `equals` it is immediate.
      const got = await store.get("grande/archivo.bin");
      expect(got !== undefined && Buffer.from(got).equals(big)).toBe(true);
    });

    it("reemplaza un archivo existente", async () => {
      const { store } = await open();
      await store.put("informe.csv", bytes("uno,dos"));
      await store.put("informe.csv", bytes("tres"));
      expect(await store.get("informe.csv")).toEqual(bytes("tres"));
      expect(await store.list()).toEqual([{ key: "informe.csv", size: 4 }]);
    });

    it("borra un archivo, y borrar uno que no existe no falla", async () => {
      const { store } = await open();
      await store.put("a/b.txt", bytes("x"));
      await store.delete("a/b.txt");
      expect(await store.get("a/b.txt")).toBeUndefined();
      expect(await store.list()).toEqual([]);
      await expect(store.delete("a/b.txt")).resolves.toBeUndefined();
      await expect(store.delete("nunca/existio.txt")).resolves.toBeUndefined();
    });

    it("lo leído es una copia: cambiarlo no cambia lo guardado", async () => {
      const { store } = await open();
      const body = bytes("original");
      await store.put("k.txt", body);
      body[0] = 0;
      const read = await store.get("k.txt");
      if (read) read[1] = 0;
      expect(await store.get("k.txt")).toEqual(bytes("original"));
    });

    it("lista todo, o una carpeta con sus subcarpetas, ordenado y con tamaño", async () => {
      const { store } = await open();
      expect(await store.list()).toEqual([]);
      await store.put("reportes/2030/b.csv", bytes("bb"));
      await store.put("reportes/2030/a.csv", bytes("a"));
      await store.put("reportes/resumen.txt", bytes("ccc"));
      await store.put("reporte/x.txt", bytes("dddd"));
      await store.put("raiz.json", bytes("{}"));
      expect(await store.list()).toEqual([
        { key: "raiz.json", size: 2 },
        { key: "reporte/x.txt", size: 4 },
        { key: "reportes/2030/a.csv", size: 1 },
        { key: "reportes/2030/b.csv", size: 2 },
        { key: "reportes/resumen.txt", size: 3 },
      ]);
      expect(await store.list("reportes/")).toEqual([
        { key: "reportes/2030/a.csv", size: 1 },
        { key: "reportes/2030/b.csv", size: 2 },
        { key: "reportes/resumen.txt", size: 3 },
      ]);
      expect(await store.list("reportes/2030/")).toHaveLength(2);
      expect(await store.list("reporte/")).toEqual([{ key: "reporte/x.txt", size: 4 }]);
      expect(await store.list("otra/")).toEqual([]);
    });

    it("lista muchos archivos sin perder ninguno", async () => {
      const { store } = await open();
      const keys = Array.from({ length: 25 }, (_, i) => `lote/${String(i).padStart(2, "0")}.txt`);
      await Promise.all(keys.map((k) => store.put(k, bytes(k))));
      expect((await store.list("lote/")).map((f) => f.key)).toEqual(keys);
    });

    it("rechaza claves que no siguen las reglas, sin tocar nada", async () => {
      const { store } = await open();
      const bad = [
        "",
        "sin-extension",
        "carpeta/",
        "../fuera.txt",
        "a/../b.txt",
        "/raiz.txt",
        "a//b.txt",
        ".oculto.txt",
        "a/.oculto.txt",
        "Mayuscula.txt",
        "con espacio.txt",
        "eñe.txt",
        "a.b/c.txt",
        "a\\b.txt",
        "punto.final.",
        `${"x".repeat(125)}.txt`,
        `${FOLDER_100.repeat(4)}${"b".repeat(105)}.txt`,
        `${Array.from({ length: 16 }, () => "a").join("/")}/b.txt`,
      ];
      for (const key of bad) {
        await expect(store.put(key, bytes("x")), key).rejects.toMatchObject({
          code: "validation_failed",
        });
        await expect(store.get(key), key).rejects.toMatchObject({ code: "validation_failed" });
        await expect(store.delete(key), key).rejects.toMatchObject({ code: "validation_failed" });
      }
      expect(await store.list()).toEqual([]);
    });

    it("acepta claves al límite de las reglas", async () => {
      const { store } = await open();
      const longestName = `${"x".repeat(124)}.txt`;
      const longest = `${FOLDER_100.repeat(4)}${"b".repeat(104)}.txt`;
      const deepest = `${Array.from({ length: 15 }, () => "a").join("/")}/b.txt`;
      expect(longest).toHaveLength(512);
      for (const key of [longestName, longest, deepest, "a_b-c/archivo.tar.gz", "0/1.2"]) {
        await store.put(key, bytes(key));
        expect(await store.get(key)).toEqual(bytes(key));
      }
    });

    it("rechaza carpetas inválidas al listar", async () => {
      const { store } = await open();
      for (const folder of ["a", "/a/", "a.b/", "../", "A/", "a//"]) {
        await expect(store.list(folder), folder).rejects.toMatchObject({
          code: "validation_failed",
        });
      }
    });

    it("escrituras a la vez sobre el mismo archivo dejan una completa", async () => {
      const { store } = await open();
      const versions = Array.from({ length: 8 }, (_, i) => new Uint8Array(200_000).fill(i + 1));
      await Promise.all(versions.map((v) => store.put("mismo.bin", v)));
      const read = await store.get("mismo.bin");
      expect(read).toBeDefined();
      expect(versions).toContainEqual(read);
    });

    it("si es compartido, otra instancia ve lo guardado y lo borrado", async () => {
      const { store, sibling } = await open();
      if (!sibling) return;
      const other = sibling();
      await store.put("compartido.txt", bytes("hola"));
      expect(await other.get("compartido.txt")).toEqual(bytes("hola"));
      await other.delete("compartido.txt");
      expect(await store.get("compartido.txt")).toBeUndefined();
    });
  });
}
