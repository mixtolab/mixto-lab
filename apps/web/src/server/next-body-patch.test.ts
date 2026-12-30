/**
 * Next copies the body of each request so the door (`proxy.ts`) can read it, also that of whoever
 * has no session. Without the patch it kept each chunk as it arrived, and a few MiB one byte at a
 * time took up gigabytes (ADR 0231). These tests fail if the patch is lost, for example on
 * upgrading the version.
 */
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { getCloneableBody } from "next/dist/server/body-streams";
import { describe, expect, it, vi } from "vitest";

/**
 * What the copy receives when `bytes` arrives in chunks of `size`, all in the same array: whoever
 * keeps the chunks instead of copying them sees the last one repeated.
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
