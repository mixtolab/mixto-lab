/**
 * The index and content of a zip: what is read, what is rejected and why, and that a part that
 * decompresses much more than it says (or than allowed) is cut without holding it in memory.
 */
import { describe, expect, it } from "vitest";
import { zipBytes } from "./testing/workbook";
import {
  crc32,
  entryContent,
  INFLATE_INPUT_BYTES,
  type ZipEntry,
  ZipError,
  type ZipProblem,
  zipEntries,
} from "./zip";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function contentOf(bytes: Uint8Array, entry: ZipEntry, maxBytes = 10 ** 9): Uint8Array {
  const pieces = [...entryContent(bytes, entry, maxBytes)];
  const out = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.byteLength, 0));
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.byteLength;
  }
  return out;
}

function problemOf(run: () => unknown): ZipProblem | "none" {
  try {
    run();
    return "none";
  } catch (error) {
    if (error instanceof ZipError) return error.problem;
    throw error;
  }
}

/** Where each index entry starts, to change it in a test. */
function directoryOffsets(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.byteLength - 22;
  while (view.getUint32(end, true) !== 0x06054b50) end -= 1;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const offsets: number[] = [];
  for (let index = 0; index < count; index += 1) {
    offsets.push(at);
    at +=
      46 +
      view.getUint16(at + 28, true) +
      view.getUint16(at + 30, true) +
      view.getUint16(at + 32, true);
  }
  return offsets;
}

function patched(bytes: Uint8Array, change: (view: DataView) => void): Uint8Array {
  const copy = bytes.slice();
  change(new DataView(copy.buffer));
  return copy;
}

const entryOf = (bytes: Uint8Array, name: string): ZipEntry => {
  const entry = zipEntries(bytes).get(name);
  if (entry === undefined) throw new Error(`missing ${name}`);
  return entry;
};

describe("el índice de un zip", () => {
  it("lee las partes guardadas tal cual y las comprimidas, por su nombre en minúsculas", () => {
    for (const stored of [true, false]) {
      const bytes = zipBytes(
        { "xl/Workbook.xml": "<workbook/>", "datos/ventas.xml": "x".repeat(100_000) },
        { stored },
      );
      const entries = zipEntries(bytes);
      expect([...entries.keys()].sort()).toEqual(["datos/ventas.xml", "xl/workbook.xml"]);
      const workbook = entryOf(bytes, "xl/workbook.xml");
      expect(workbook.name).toBe("xl/Workbook.xml");
      expect(workbook.method).toBe(stored ? 0 : 8);
      expect(text(contentOf(bytes, workbook))).toBe("<workbook/>");
      expect(text(contentOf(bytes, entryOf(bytes, "datos/ventas.xml")))).toBe("x".repeat(100_000));
    }
  });

  it("el CRC-32 es el del estándar", () => {
    expect(crc32(0, new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    // By parts it gives the same as at once.
    const all = new TextEncoder().encode("planilla de ventas inventadas");
    expect(crc32(crc32(0, all.subarray(0, 7)), all.subarray(7))).toBe(crc32(0, all));
  });

  it("lo que no es un zip se dice: un texto, unos bytes al azar o un zip cortado", () => {
    expect(problemOf(() => zipEntries(new TextEncoder().encode("id,nombre\n1,Ana\n")))).toBe(
      "not_zip",
    );
    expect(problemOf(() => zipEntries(new Uint8Array(4096).fill(0x50)))).toBe("not_zip");
    const bytes = zipBytes({ "a.xml": "<a/>" });
    expect(problemOf(() => zipEntries(bytes.subarray(0, bytes.byteLength - 5)))).toBe("not_zip");
  });

  it("zip64, cifrado, varios discos o un método desconocido no se leen", () => {
    const bytes = zipBytes({ "a.xml": "<a/>", "b.xml": "<b/>" });
    const [first = 0] = directoryOffsets(bytes);
    const end = bytes.byteLength - 22;
    const zip64 = patched(bytes, (view) => view.setUint16(end + 10, 0xffff, true));
    expect(problemOf(() => zipEntries(zip64))).toBe("unsupported");
    const sizes64 = patched(bytes, (view) => view.setUint32(first + 24, 0xffffffff, true));
    expect(problemOf(() => zipEntries(sizes64))).toBe("unsupported");
    const encrypted = patched(bytes, (view) => view.setUint16(first + 8, 1, true));
    expect(problemOf(() => zipEntries(encrypted))).toBe("unsupported");
    const disks = patched(bytes, (view) => view.setUint16(end + 4, 1, true));
    expect(problemOf(() => zipEntries(disks))).toBe("unsupported");
    const method = patched(bytes, (view) => view.setUint16(first + 10, 12, true));
    expect(problemOf(() => zipEntries(method))).toBe("unsupported");
  });

  it("dos partes con el mismo nombre, o una parte fuera de lugar, son un zip dañado", () => {
    const twice = zipBytes({ "xl/a.xml": "<a/>", "XL/A.xml": "<b/>" });
    expect(problemOf(() => zipEntries(twice))).toBe("damaged");
    const bytes = zipBytes({ "a.xml": "<a/>" });
    const [first = 0] = directoryOffsets(bytes);
    const away = patched(bytes, (view) => view.setUint32(first + 42, bytes.byteLength, true));
    expect(problemOf(() => zipEntries(away))).toBe("damaged");
    const longer = patched(bytes, (view) => view.setUint32(first + 20, 10_000, true));
    expect(problemOf(() => zipEntries(longer))).toBe("damaged");
  });

  it("un byte cambiado se nota en el CRC-32", () => {
    const bytes = zipBytes({ "a.xml": "<celda>12345</celda>" }, { stored: true });
    const entry = entryOf(bytes, "a.xml");
    const broken = patched(bytes, (view) => view.setUint8(entry.dataStart + 8, 0x39));
    expect(problemOf(() => contentOf(broken, entryOf(broken, "a.xml")))).toBe("damaged");
  });
});

describe("una parte que descomprime de más", () => {
  // Fifty megabytes of zeros: compressed they are some fifty kilobytes.
  const zeros = new Uint8Array(50 * 1024 * 1024);
  const bomb = zipBytes({ "xl/worksheets/sheet1.xml": zeros });
  zeros.fill(0);

  it("si el índice dice más que el tope, no se descomprime nada", () => {
    const entry = entryOf(bomb, "xl/worksheets/sheet1.xml");
    expect(entry.compressedSize).toBeLessThan(200_000);
    const content = entryContent(bomb, entry, 1024 * 1024);
    expect(problemOf(() => content.next())).toBe("too_large");
  });

  it("si el índice miente, se corta apenas sale más de lo que dijo, y nunca de golpe", () => {
    const [first = 0] = directoryOffsets(bomb);
    const lying = patched(bomb, (view) => view.setUint32(first + 24, 1000, true));
    const entry = entryOf(lying, "xl/worksheets/sheet1.xml");
    expect(entry.size).toBe(1000);
    let delivered = 0;
    let largest = 0;
    const problem = problemOf(() => {
      for (const piece of entryContent(lying, entry, 10 ** 9)) {
        delivered += piece.byteLength;
        largest = Math.max(largest, piece.byteLength);
      }
    });
    expect(problem).toBe("damaged");
    // What was delivered does not exceed what the index said.
    expect(delivered).toBeLessThanOrEqual(1000);
    expect(largest).toBeLessThanOrEqual(1000);
  });

  it("lo descomprimido sale de a pedazos acotados por lo que se empuja", () => {
    const entry = entryOf(bomb, "xl/worksheets/sheet1.xml");
    let largest = 0;
    let total = 0;
    for (const piece of entryContent(bomb, entry, 10 ** 9)) {
      largest = Math.max(largest, piece.byteLength);
      total += piece.byteLength;
    }
    expect(total).toBe(50 * 1024 * 1024);
    // Deflate does not give more than some thousand times what goes in.
    expect(largest).toBeLessThanOrEqual(INFLATE_INPUT_BYTES * 1032 + 32 * 1024);
  });
});
