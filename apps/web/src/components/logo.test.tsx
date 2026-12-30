/**
 * The logo goes in the theme text color and no other (ADR 0143). What is seen on screen, with the
 * theme applied, is checked by `e2e/logo.spec.ts`; here, what the component draws.
 */
import { readFileSync } from "node:fs";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import es from "../../messages/es.json";
import { Logo, type LogoVariant } from "./logo";

function dibujo(variant: LogoVariant, className = ""): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
      <Logo variant={variant} className={className} />
    </NextIntlClientProvider>,
  );
}

/** The drawing tags with that name, each with its attributes. */
function etiquetas(html: string, nombre: string): Map<string, string>[] {
  return [...html.matchAll(new RegExp(`<${nombre}\\b([^>]*)>`, "g"))].map(
    (tag) =>
      new Map(
        [...(tag[1] ?? "").matchAll(/([\w:-]+)="([^"]*)"/g)].map((a) => [a[1] ?? "", a[2] ?? ""]),
      ),
  );
}

describe.each<[LogoVariant, number]>([
  ["full", 2],
  ["symbol", 1],
])("el logo (%s)", (variant, trazos) => {
  it("toma el color del texto del tema, y no agrega ninguna otra clase", () => {
    const [svg] = etiquetas(dibujo(variant, "h-8"), "svg");
    const clases = svg?.get("class")?.split(/\s+/).filter(Boolean).sort();
    expect(clases).toEqual(["block", "h-8", "shrink-0", "text-foreground"]);
    expect(svg?.get("fill")).toBe("currentColor");
    expect(svg?.has("style")).toBe(false);
    expect(svg?.has("color")).toBe(false);
  });

  it("ningún trazo pone un color por su cuenta", () => {
    const paths = etiquetas(dibujo(variant), "path");
    expect(paths).toHaveLength(trazos);
    for (const path of paths) {
      const atributos = [...path.keys()].filter((name) => name !== "d" && name !== "fill-rule");
      expect(atributos).toEqual([]);
    }
  });
});

/**
 * A stroke as its shape (the commands) and its numbers, to compare without looking at the decimals.
 */
function partes(d: string): { ordenes: string; numeros: number[] } {
  const numero = /-?\d+(?:\.\d+)?/g;
  return { ordenes: d.replace(numero, "#"), numeros: [...d.matchAll(numero)].map(Number) };
}

it("el logo completo es la variante con el nombre entero de la marca, sin redibujar", () => {
  const original = readFileSync(
    new URL("../../../../docs/brand/logo/svg/mixtolab-logo-black.svg", import.meta.url),
    "utf8",
  );
  const app = dibujo("full");
  expect(etiquetas(app, "svg")[0]?.get("viewBox")).toBe(
    etiquetas(original, "svg")[0]?.get("viewBox"),
  );
  // The symbol is written differently (67 and 67.0): that is why the numbers are compared, not the
  // text.
  const trazos = (html: string) => etiquetas(html, "path").map((p) => partes(p.get("d") ?? ""));
  const enLaApp = trazos(app);
  const enLaMarca = trazos(original);
  expect(enLaApp.map((t) => t.ordenes)).toEqual(enLaMarca.map((t) => t.ordenes));
  const lejos = enLaApp.flatMap((trazo, i) =>
    trazo.numeros.filter(
      (n, j) => !(Math.abs(n - (enLaMarca[i]?.numeros[j] ?? Number.NaN)) < 0.002),
    ),
  );
  expect(lejos).toEqual([]);
});
