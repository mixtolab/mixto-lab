/** El código de la capa no escribe ningún color: todos llegan en el tema. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL(".", import.meta.url));
const LITERAL_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/;
const NAMED_COLOR = /["'`](white|black|red|green|blue|gray|grey|orange|yellow|purple|pink)["'`]/i;

const files = readdirSync(SRC, { withFileTypes: true })
  // Las pruebas y sus ayudas arman colores como entrada. `color.ts` los lee: su forma va escrita.
  .filter((e) => e.isFile() && /\.ts$/.test(e.name) && !e.name.endsWith(".test.ts"))
  .map((e) => e.name)
  .filter((name) => name !== "color.ts");

const withoutComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("el código de la capa", () => {
  it("no escribe un color", () => {
    expect(files).toContain("style.ts");
    const found = files.flatMap((name) =>
      withoutComments(readFileSync(join(SRC, name), "utf8"))
        .split("\n")
        .filter((line) => LITERAL_COLOR.test(line) || NAMED_COLOR.test(line))
        .map((line) => `${name}: ${line.trim()}`),
    );
    expect(found).toEqual([]);
  });

  it("la regla ve un color escrito a mano", () => {
    expect(LITERAL_COLOR.test(`color: "${"#"}ff0000"`)).toBe(true);
    expect(NAMED_COLOR.test('fill: "white"')).toBe(true);
  });
});
