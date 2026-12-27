import { describe, expect, it } from "vitest";
import { toHex } from "./color";

/** Las muestras son entradas de la conversión, armadas por partes: aquí no se pinta nada. */
const hex = (body: string) => `#${body}`;
const oklch = (body: string) => `oklch(${body})`;

describe("un color del tema para la librería", () => {
  it.each([
    [hex("AbC"), hex("aabbcc")],
    [hex("A1B2C3"), hex("a1b2c3")],
    [hex("a1b2c380"), hex("a1b2c380")],
    [oklch("100% 0 0"), hex("ffffff")],
    [oklch("0 0 0"), hex("000000")],
    // El rojo puro de sRGB, según la especificación CSS Color 4.
    [oklch("0.627955 0.257683 29.2339"), hex("ff0000")],
    [oklch("62.7955% 0.257683 29.2339 / 50%"), hex("ff000080")],
  ])("%s", (given, expected) => {
    expect(toHex(given)).toBe(expected);
  });
});
