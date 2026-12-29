/**
 * A widget's classes reach the app CSS without touching anything outside its folder (ADR 0166). The
 * `@source` line of `globals.css` is compiled with real Tailwind over a made-up tree with the same
 * shape as the repo: a pattern that ends in the folder (`widget-*\/src`) collects nothing.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../..", import.meta.url));
const require = createRequire(join(APP, "package.json"));

type Processor = {
  process(css: string, options: { from: string }): Promise<{ css: string }>;
};

async function compile(css: string, from: string): Promise<string> {
  const plugin = (await import(require.resolve("@tailwindcss/postcss"))).default;
  const postcss = createRequire(require.resolve("@tailwindcss/postcss"))("postcss") as (
    plugins: unknown[],
  ) => Processor;
  return (await postcss([plugin()]).process(css, { from })).css;
}

// Inside the app's `node_modules`: `tailwindcss` resolves there and git does not look at it.
const cache = join(APP, "node_modules/.cache");
mkdirSync(cache, { recursive: true });
const root = mkdtempSync(join(cache, "mx-estilos-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, text: string): string {
  const full = join(root, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

describe("los estilos de los widgets", () => {
  it("el patrón de globals.css recoge las clases de cualquier paquete de widget", async () => {
    const globals = readFileSync(join(APP, "src/app/globals.css"), "utf8");
    const line = globals.split("\n").find((l) => l.startsWith("@source") && l.includes("widget-"));
    expect(line).toBeDefined();
    write(
      "packages/widget-inventado/src/partes/forma.tsx",
      'export const clases = "decoration-wavy";\n',
    );
    write("packages/otra-cosa/src/forma.tsx", 'export const clases = "decoration-dotted";\n');
    const from = write("apps/web/src/app/globals.css", "");
    const css = await compile(`@import "tailwindcss" source(none);\n${line}\n`, from);
    expect(css).toContain(".decoration-wavy");
    expect(css).not.toContain(".decoration-dotted");
  });

  it("globals.css recoge las clases de las piezas que comparten los widgets", async () => {
    // The figure, the variation and the name of a part live in `@mixto/widgets-kit`, which does not
    // match the widgets pattern: without its line, its classes would not reach the CSS (ADR 0184).
    const globals = readFileSync(join(APP, "src/app/globals.css"), "utf8");
    const lines = globals.split("\n").filter((l) => l.startsWith("@source"));
    write("packages/widgets-kit/src/pieza.tsx", 'export const clases = "decoration-double";\n');
    const from = write("apps/web/src/app/globals.css", "");
    const css = await compile(`@import "tailwindcss" source(none);\n${lines.join("\n")}\n`, from);
    expect(css).toContain(".decoration-double");
  });
});
