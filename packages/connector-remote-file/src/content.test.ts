/**
 * The fingerprint between the downloads of one same read (`content.ts`): what whoever reads
 * receives is always what the first download gave, or an error. Never bytes of two versions of the
 * file.
 */
import { describe, expect, it } from "vitest";
import { BLOCK_BYTES, remoteContent } from "./content";
import type { Download } from "./provider";

/** A file that can be changed between downloads, delivered in chunks of `chunk` bytes. */
function source(initial: Uint8Array, chunk = 1000) {
  let bytes = initial;
  return {
    set(next: Uint8Array) {
      bytes = next;
    },
    async download(): Promise<Download> {
      const current = bytes;
      return {
        size: current.byteLength,
        body: (async function* () {
          for (let from = 0; from < current.byteLength; from += chunk) {
            yield current.subarray(from, from + chunk);
          }
        })(),
      };
    },
  };
}

function filled(length: number, value: number): Uint8Array {
  return new Uint8Array(length).fill(value);
}

async function readUpTo(stream: AsyncIterable<Uint8Array>, limit = Infinity): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const part of stream) {
    parts.push(part);
    total += part.byteLength;
    if (total >= limit) break;
  }
  return Buffer.concat(parts);
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("it did not fail");
}

const CHANGED = "The file changed while it was being read";

describe("el contenido de un archivo remoto", () => {
  it("dos descargas iguales entregan lo mismo", async () => {
    const file = filled(BLOCK_BYTES * 2 + 17, 7);
    const remote = source(file);
    const content = remoteContent("datos.csv", () => remote.download());
    expect(await readUpTo(content.stream())).toEqual(Buffer.from(file));
    expect(await readUpTo(content.stream())).toEqual(Buffer.from(file));
    expect(content.downloads).toBe(2);
    expect(content.size).toBe(file.byteLength);
  });

  it("un cambio del mismo largo falla antes de entregar el bloque distinto", async () => {
    const file = filled(BLOCK_BYTES * 2 + 17, 7);
    const remote = source(file);
    const content = remoteContent("datos.csv", () => remote.download());
    await readUpTo(content.stream());
    const next = file.slice();
    next[BLOCK_BYTES + 5] = 8;
    remote.set(next);
    const received: Uint8Array[] = [];
    const error = await failure(async () => {
      for await (const part of content.stream()) received.push(part);
    });
    expect(error instanceof Error && error.message).toBe(CHANGED);
    // Only the first block arrived, which was equal.
    expect(Buffer.concat(received)).toEqual(Buffer.from(file.subarray(0, BLOCK_BYTES)));
  });

  it("una segunda descarga que se deja antes del final entrega solo lo que era igual", async () => {
    const file = filled(BLOCK_BYTES * 3, 1);
    const remote = source(file);
    const content = remoteContent("datos.csv", () => remote.download());
    await readUpTo(content.stream());
    const next = file.slice();
    next[BLOCK_BYTES * 2 + 1] = 2;
    remote.set(next);
    // Whoever reads keeps what the first block gave and stops reading: what they received was
    // equal.
    const head = await readUpTo(content.stream(), 10);
    expect(head.byteLength).toBeGreaterThanOrEqual(10);
    expect(head).toEqual(Buffer.from(file.subarray(0, head.byteLength)));
  });

  it("un archivo chico (un solo bloque) cambiado no entrega nada", async () => {
    const remote = source(new TextEncoder().encode("id\n1\n2\n"));
    const content = remoteContent("datos.csv", () => remote.download());
    await readUpTo(content.stream());
    remote.set(new TextEncoder().encode("id\n9\n2\n"));
    const received: Uint8Array[] = [];
    const error = await failure(async () => {
      for await (const part of content.stream()) received.push(part);
    });
    expect(error instanceof Error && error.message).toBe(CHANGED);
    expect(received).toEqual([]);
  });

  it("un archivo que creció o se achicó falla", async () => {
    for (const [first, second] of [
      [BLOCK_BYTES, BLOCK_BYTES + 1],
      [BLOCK_BYTES + 1, BLOCK_BYTES],
      [BLOCK_BYTES * 2, BLOCK_BYTES],
      [10, 0],
    ] as const) {
      const remote = source(filled(first, 3));
      const content = remoteContent("datos.csv", () => remote.download());
      await readUpTo(content.stream());
      remote.set(filled(second, 3));
      const error = await failure(() => readUpTo(content.stream()));
      expect(error instanceof Error && error.message, `${first} → ${second}`).toBe(CHANGED);
    }
  });

  it("de un archivo que creció no se entrega nada de lo que tiene de más", async () => {
    // Review of task 22. With a size that is exactly a number of blocks, what grew starts a new
    // block, which has no fingerprint to compare with: it is cut on starting it.
    for (const extra of [1, 5000, BLOCK_BYTES + 3]) {
      const file = filled(BLOCK_BYTES * 2, 3);
      const remote = source(file);
      const content = remoteContent("datos.csv", () => remote.download());
      await readUpTo(content.stream());
      remote.set(filled(BLOCK_BYTES * 2 + extra, 3));
      const received: Uint8Array[] = [];
      const error = await failure(async () => {
        for await (const part of content.stream()) received.push(part);
      });
      expect(error instanceof Error && error.message, `${extra}`).toBe(CHANGED);
      expect(Buffer.concat(received), `${extra}`).toEqual(Buffer.from(file));
    }
  });

  it("una primera lectura dejada a medias no fija nada que falle después", async () => {
    const file = filled(BLOCK_BYTES * 2, 5);
    const remote = source(file);
    const content = remoteContent("datos.csv", () => remote.download());
    await readUpTo(content.stream(), 10);
    expect(await readUpTo(content.stream())).toEqual(Buffer.from(file));
  });

  it("entrega igual con trozos que cruzan los bordes de los bloques", async () => {
    const file = new Uint8Array(BLOCK_BYTES * 2 + 3);
    for (let index = 0; index < file.byteLength; index += 1) file[index] = index % 251;
    const remote = source(file, 70_001);
    const content = remoteContent("datos.csv", () => remote.download());
    expect(await readUpTo(content.stream())).toEqual(Buffer.from(file));
    expect(await readUpTo(content.stream())).toEqual(Buffer.from(file));
  });
});
