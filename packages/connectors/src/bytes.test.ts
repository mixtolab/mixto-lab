import { describe, expect, it } from "vitest";
import { ByteCollector } from "./bytes";

const sequence = (length: number, from = 0) =>
  Uint8Array.from({ length }, (_, index) => (from + index) % 251);

describe("ByteCollector", () => {
  it("copia cada trozo al recibirlo: cambiarlo después no cambia lo juntado", () => {
    const collected = new ByteCollector(10);
    const chunk = new Uint8Array([1]);
    for (const byte of [1, 2, 3]) {
      chunk[0] = byte;
      expect(collected.add(chunk)).toBe(true);
    }
    expect(collected.size).toBe(3);
    expect([...collected.bytes()]).toEqual([1, 2, 3]);
  });

  it("junta en orden trozos que obligan a crecer, y entrega el tamaño justo", () => {
    const collected = new ByteCollector(1024 * 1024);
    const all = sequence(300_000);
    for (let at = 0; at < all.length; at += 7_001) collected.add(all.subarray(at, at + 7_001));
    const bytes = collected.bytes();
    expect(bytes.byteLength).toBe(all.length);
    expect(bytes.buffer.byteLength).toBe(all.length);
    expect(Buffer.from(bytes).equals(Buffer.from(all))).toBe(true);
  });

  it("llega justo al tope y rechaza el trozo que lo pasa sin copiarlo", () => {
    const collected = new ByteCollector(100_000);
    expect(collected.add(sequence(99_999))).toBe(true);
    expect(collected.add(sequence(1))).toBe(true);
    expect(collected.add(sequence(1))).toBe(false);
    expect(collected.size).toBe(100_000);
    expect(collected.bytes().buffer.byteLength).toBe(100_000);
  });

  it("con un tope que no es un número no cabe nada", () => {
    const collected = new ByteCollector(Number.NaN);
    expect(collected.add(sequence(1))).toBe(false);
    expect(collected.bytes().byteLength).toBe(0);
  });
});
