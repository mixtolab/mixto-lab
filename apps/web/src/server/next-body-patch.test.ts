/**
 * Next copia el cuerpo de cada petición para que la puerta (`proxy.ts`) pueda leerlo, también el
 * de quien no tiene sesión. Sin el parche guardaba cada trozo tal como llegaba, y unos MiB de a un
 * byte ocupaban gigas (ADR 0231). Estas pruebas caen si el parche se pierde, por ejemplo al subir
 * de versión.
 */
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { getCloneableBody } from "next/dist/server/body-streams";
import { describe, expect, it, vi } from "vitest";

/**
 * Lo que recibe la copia cuando `bytes` llega en trozos de `size`, todos en el mismo arreglo: quien
 * guarda los trozos en vez de copiarlos ve el último repetido.
 */
async function cloned(bytes: Uint8Array, size: number, limit?: number): Promise<Buffer> {
  const input = new Readable({ read() {} });
  const copy = getCloneableBody(input as IncomingMessage, limit).cloneBodyStream();
  const chunk = Buffer.alloc(size);
  for (let at = 0; at < bytes.length; at += size) {
    const piece = bytes.subarray(at, at + size);
    chunk.set(piece);
    input.emit("data", chunk.subarray(0, piece.length));
  }
  input.emit("end");
  const parts: Buffer[] = [];
  for await (const part of copy) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

const sequence = (length: number) => Uint8Array.from({ length }, (_, index) => index % 251);

describe("la copia del cuerpo que hace Next", () => {
  it("copia los trozos al recibirlos, en orden y aunque pasen de un bloque", async () => {
    for (const [length, size] of [
      [300, 1],
      [200_000, 7_001],
      [200_000, 100_000],
    ] as const) {
      const bytes = sequence(length);
      expect((await cloned(bytes, size)).equals(Buffer.from(bytes))).toBe(true);
    }
  });

  it("al pasar el tope entrega lo que cabía, como antes", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const got = await cloned(sequence(150_000), 1_000, 100_000);
      expect(got.equals(Buffer.from(sequence(100_000)))).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
