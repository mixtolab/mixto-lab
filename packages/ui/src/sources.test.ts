import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL(".", import.meta.url));
const files = readdirSync(SRC).filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."));

/** Un color escrito como valor: hexadecimal, una función de color o un nombre de CSS suelto. */
const COLOR =
  /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgba?|hsla?|hwb|oklab|oklch|lab|lch|color-mix)\(|(?:bg|text|border|fill|stroke|outline|ring|accent|shadow|from|to|via|decoration|caret)-(?:\[|white|black)/i;

const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

describe("las piezas no escriben colores", () => {
  it("ningún archivo del paquete trae uno", () => {
    expect(files.length).toBeGreaterThan(12);
    const found = files.filter((name) =>
      COLOR.test(withoutComments(readFileSync(`${SRC}${name}`, "utf8"))),
    );
    expect(found).toEqual([]);
  });

  it("la regla ve cada forma", () => {
    for (const text of [
      '"#fff"',
      '"#1d1b18"',
      "rgb(0 0 0)",
      "oklch(60% 0.1 20)",
      '"bg-white"',
      '"text-[red]"',
    ]) {
      expect(COLOR.test(text), text).toBe(true);
    }
    expect(COLOR.test('"bg-primary text-foreground border-b"')).toBe(false);
  });
});
