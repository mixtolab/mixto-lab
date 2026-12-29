/**
 * Rules of the end-to-end walkthroughs checked by reading their code (ADR 0058): each walkthrough
 * uses the `test` of `e2e/fixtures.ts`, which fails if the browser console shows a violation of the
 * content policy. A new walkthrough that imported Playwright's `test` directly, or opened its own
 * browser, would be left without that watcher.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const E2E = fileURLToPath(new URL("../e2e", import.meta.url));

const specs = readdirSync(E2E)
  .filter((name) => name.endsWith(".spec.ts"))
  .map((name) => ({ name, text: readFileSync(join(E2E, name), "utf8") }));

/** The `test` comes from the file with the watcher. */
const FROM_FIXTURES = /import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*"\.\/fixtures"/;
/** Anything (that is not just a type) imported directly from Playwright. */
const FROM_PLAYWRIGHT = /^import\s+(?!type\b)[^;]*from\s*"@playwright\/test"/m;
/** A browser opened by hand, outside the contexts the `test` watches. */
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
