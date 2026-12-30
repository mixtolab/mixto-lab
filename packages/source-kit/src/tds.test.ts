/**
 * The driver patch (`patches/tedious@20.6.0.patch`): `decimal`, `numeric`, `money` and `smallmoney`
 * come out as exact text. It is given the bytes as the server sends them, without a server. If the
 * patch is not applied, they come out as a number and these tests fail.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const parser: unknown = createRequire(import.meta.url)("tedious/lib/value-parser.js");

function readValue(
  bytes: Buffer,
  metadata: { type: { name: string }; precision?: number; scale?: number },
): unknown {
  const read: unknown = Reflect.get(Object(parser), "readValue");
  if (typeof read !== "function") throw new Error("the driver has no readValue");
  const result: unknown = read(bytes, 0, metadata, { useUTC: true });
  return Reflect.get(Object(result), "value");
}

/**
 * A `decimal` as it travels: length, sign (1 is positive) and the integer without scale, backwards.
 */
function decimalBytes(units: bigint, size: 4 | 8 | 12 | 16): Buffer {
  const bytes = Buffer.alloc(size + 2);
  bytes.writeUInt8(size + 1, 0);
  bytes.writeUInt8(units < 0n ? 0 : 1, 1);
  let rest = units < 0n ? -units : units;
  for (let at = 0; at < size; at += 1) {
    bytes.writeUInt8(Number(rest & 0xffn), 2 + at);
    rest >>= 8n;
  }
  return bytes;
}

/** A `money` as it travels: first the high half. */
function moneyBytes(units: bigint): Buffer {
  const bytes = Buffer.alloc(9);
  bytes.writeUInt8(8, 0);
  bytes.writeInt32LE(Number(units >> 32n), 1);
  bytes.writeUInt32LE(Number(units & 0xffffffffn), 5);
  return bytes;
}

const numeric = (scale: number) => ({ type: { name: "NumericN" }, precision: 38, scale });

describe("el controlador no pierde cifras", () => {
  it.each([
    [0n, 4, 0, "0"],
    [5n, 4, 2, "0.05"],
    [-5n, 4, 2, "-0.05"],
    [123456789n, 4, 2, "1234567.89"],
    [12345678901234567n, 8, 2, "123456789012345.67"],
    [-99999999999999999999999999n, 12, 8, "-999999999999999999.99999999"],
    [99999999999999999999999999999999999999n, 16, 0, "99999999999999999999999999999999999999"],
    [1n, 16, 37, "0.0000000000000000000000000000000000001"],
  ] as const)("decimal %s con %i bytes y escala %i", (units, size, scale, text) => {
    expect(readValue(decimalBytes(units, size), numeric(scale))).toBe(text);
  });

  it.each([
    [0n, "0.0000"],
    [1n, "0.0001"],
    [-1n, "-0.0001"],
    [9223372036854775807n, "922337203685477.5807"],
    [-9223372036854775808n, "-922337203685477.5808"],
  ] as const)("money %s", (units, text) => {
    expect(readValue(moneyBytes(units), { type: { name: "MoneyN" } })).toBe(text);
  });

  it("smallmoney", () => {
    const bytes = Buffer.alloc(5);
    bytes.writeUInt8(4, 0);
    bytes.writeInt32LE(-2147483648, 1);
    expect(readValue(bytes, { type: { name: "MoneyN" } })).toBe("-214748.3648");
  });

  it("espera más bytes si el número llegó cortado", () => {
    const whole = decimalBytes(12345678901234567n, 8);
    expect(() => readValue(whole.subarray(0, 6), numeric(2))).toThrow(
      expect.objectContaining({ byteCount: 10 }),
    );
  });
});
