/**
 * Ningún componente de servidor dibuja un `<svg>` o un `<math>` (ADR 0147): su contenido puede
 * llegar en partes, y React escribe la parte que llega tarde dentro de un contenedor con
 * `style="display:none"`, que la política de contenido bloquea. El dibujo va en un archivo con
 * `"use client"`. La conducta se prueba en `app/w/[slug]/settings/appearance/partes-tarde.test.tsx`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL(".", import.meta.url));

/** Los que dibujan sin `"use client"`, cada uno con la razón por la que hoy no puede fallar. */
const EXCEPCIONES: ReadonlyMap<string, string> = new Map([
  [
    "components/logo.tsx",
    "lo usan el armazón, que es de cliente, y el layout público, que no tiene un límite de carga encima: el HTML espera a que llegue entero",
  ],
]);

/** El código sin los bloques de comentario ni las líneas que son solo un comentario. */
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
    // Un comentario que lo nombra no dibuja nada.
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
    // Next solo pone un límite donde hay un `loading.tsx`, y envuelve lo que está debajo del
    // layout de su carpeta: al layout público, que dibuja el logo, solo lo envolvería este.
    expect(existsSync(join(SRC, "app/loading.tsx"))).toBe(false);
    expect(readFileSync(join(SRC, "app/layout.tsx"), "utf8")).not.toContain("Suspense");
  });
});
