/**
 * Reglas de los recorridos de punta a punta que se comprueban leyendo su código (ADR 0058): cada
 * recorrido usa el `test` de `e2e/fixtures.ts`, que falla si la consola del navegador muestra una
 * violación de la política de contenido. Un recorrido nuevo que importara el `test` de Playwright
 * directo, o que abriera su propio navegador, quedaría sin ese vigilante.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const E2E = fileURLToPath(new URL("../e2e", import.meta.url));

const specs = readdirSync(E2E)
  .filter((name) => name.endsWith(".spec.ts"))
  .map((name) => ({ name, text: readFileSync(join(E2E, name), "utf8") }));

/** El `test` sale del archivo con el vigilante. */
const FROM_FIXTURES = /import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*"\.\/fixtures"/;
/** Cualquier cosa (que no sea solo un tipo) importada directo de Playwright. */
const FROM_PLAYWRIGHT = /^import\s+(?!type\b)[^;]*from\s*"@playwright\/test"/m;
/** Un navegador abierto a mano, fuera de los contextos que vigila el `test`. */
const OWN_BROWSER = /\b(chromium|firefox|webkit)\s*\.\s*(launch|connect)|connectOverCDP/;

describe("recorridos vigilados", () => {
  it("hay recorridos que revisar", () => {
    expect(specs.length).toBeGreaterThan(10);
  });

  it("cada recorrido usa el test con el vigilante de la política de contenido", () => {
    const offenders = specs
      .filter(({ text }) => !FROM_FIXTURES.test(text) || FROM_PLAYWRIGHT.test(text))
      .map(({ name }) => name);
    expect(offenders).toEqual([]);
  });

  it("ningún recorrido abre su propio navegador", () => {
    const offenders = specs.filter(({ text }) => OWN_BROWSER.test(text)).map(({ name }) => name);
    expect(offenders).toEqual([]);
  });

  it("las reglas reconocen lo que tienen que reconocer", () => {
    expect(FROM_FIXTURES.test('import { expect, type Page, test } from "./fixtures";')).toBe(true);
    expect(FROM_FIXTURES.test('import { expect, test } from "@playwright/test";')).toBe(false);
    expect(FROM_PLAYWRIGHT.test('import { expect, test } from "@playwright/test";')).toBe(true);
    expect(FROM_PLAYWRIGHT.test('import type { Page } from "@playwright/test";')).toBe(false);
    expect(OWN_BROWSER.test("const navegador = await chromium.launch();")).toBe(true);
    expect(OWN_BROWSER.test("const otro = await browser.newContext();")).toBe(false);
  });
});
