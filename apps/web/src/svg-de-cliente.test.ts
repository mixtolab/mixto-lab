/**
 * No server component draws an `<svg>` or a `<math>` (ADR 0147): its content may arrive in parts,
 * and React writes the part that arrives late inside a container with `style="display:none"`, which
 * the content policy blocks. The drawing goes in a file with `"use client"`. The behavior is tested
 * in `app/w/[slug]/settings/appearance/partes-tarde.test.tsx`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL(".", import.meta.url));

/** Those that draw without `"use client"`, each with the reason it cannot fail today. */
const EXCEPCIONES: ReadonlyMap<string, string> = new Map([
  [
    "components/logo.tsx",
    "lo usan el armazón, que es de cliente, y el layout público, que no tiene un límite de carga encima: el HTML espera a que llegue entero",
  ],
]);

/** The code without the comment blocks or the lines that are only a comment. */
const sinComentarios = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function dibujaSinSerDeCliente(source: string): boolean {
  const code = sinComentarios(source).trimStart();
  return !/^(["'])use client\1/.test(code) && /<(svg|math)(?=[\s/>])/.test(code);
}

describe("los dibujos de la app", () => {
  it("la regla reconoce un dibujo de servidor y deja pasar uno de cliente", () => {
    const dibujo = "export const D = () => <svg><rect /></svg>;";
    expect(dibujaSinSerDeCliente(dibujo)).toBe(true);
    expect(dibujaSinSerDeCliente("export const M = () => <math />;")).toBe(true);
    expect(dibujaSinSerDeCliente(`// nota\n"use client";\n${dibujo}`)).toBe(false);
    // A comment that names it draws nothing.
    expect(dibujaSinSerDeCliente("// un <svg> en un comentario\nexport {};")).toBe(false);
  });

  it("ningún archivo dibuja un <svg> o un <math> fuera de un componente de cliente", () => {
    const encontrados = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".tsx") && !path.endsWith(".test.tsx"))
      .filter((path) => dibujaSinSerDeCliente(readFileSync(join(SRC, path), "utf8")))
      .map((path) => path.split(sep).join("/"));
    expect(encontrados.filter((path) => !EXCEPCIONES.has(path))).toEqual([]);
  });

  it("el layout público sigue sin un límite de carga encima (lo que sostiene la excepción)", () => {
    // Next only sets a boundary where there is a `loading.tsx`, and it wraps what is below its
    // folder's layout: the public layout, which draws the logo, would only be wrapped by this one.
    expect(existsSync(join(SRC, "app/loading.tsx"))).toBe(false);
    expect(readFileSync(join(SRC, "app/layout.tsx"), "utf8")).not.toContain("Suspense");
  });
});
