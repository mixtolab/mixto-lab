/**
 * Las clases de un widget llegan al CSS de la app sin tocar nada fuera de su carpeta (ADR 0166). Se
 * compila con Tailwind de verdad la línea `@source` de `globals.css` sobre un árbol inventado con
 * la misma forma del repo: un patrón que termina en la carpeta (`widget-*\/src`) no recoge nada.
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

// Dentro de `node_modules` de la app: ahí se resuelve `tailwindcss` y git no lo mira.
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
    // La cifra, la variación y el nombre de una parte viven en `@mixto/widgets-kit`, que no calza
    // con el patrón de los widgets: sin su línea, sus clases no llegarían al CSS (ADR 0184).
    const globals = readFileSync(join(APP, "src/app/globals.css"), "utf8");
    const lines = globals.split("\n").filter((l) => l.startsWith("@source"));
    write("packages/widgets-kit/src/pieza.tsx", 'export const clases = "decoration-double";\n');
    const from = write("apps/web/src/app/globals.css", "");
    const css = await compile(`@import "tailwindcss" source(none);\n${lines.join("\n")}\n`, from);
    expect(css).toContain(".decoration-double");
  });
});
