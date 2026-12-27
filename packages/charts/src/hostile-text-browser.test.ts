/**
 * Lo de `hostile-text.test.ts`, en Chromium y en lienzo (ADR 0218): el dibujo vectorial de
 * Node mide los textos con una cuenta propia, y en un navegador los mide el lienzo. La capa se
 * empaqueta con la librería parcheada, como la carga la app, y dibuja cada caso en una página en
 * blanco, sin la app ni sus servidores.
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { HostileReport } from "./testing/hostile-page";
import { HOSTILE_TEXTS } from "./testing/hostile-text";

/** Empaquetar y abrir un navegador es el trabajo que esta prueba necesita (ADR 0207). */
const BROWSER_MS = 60_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
}, BROWSER_MS);
afterAll(async () => {
  await browser.close();
});

async function bundle(): Promise<string> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./testing/hostile-page.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  const [file] = result.outputFiles;
  if (!file) throw new Error("esbuild did not write the page");
  return file.text;
}

it(
  "en Chromium, ningún texto toca un objeto global ni hace caer el dibujo",
  async () => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.setContent("<!doctype html><meta charset=utf-8><body></body>");
    await page.addScriptTag({ content: await bundle() });
    const report = (await page.evaluate(() => Reflect.get(window, "__hostile"))) as HostileReport;
    await page.close();
    expect(errors).toEqual([]);
    expect(report.problems).toEqual([]);
    expect(report.cases).toBeGreaterThan(100);
    // El texto llega a dibujarse: cada clave se pintó en el lienzo.
    expect(HOSTILE_TEXTS.filter((text) => !report.painted.includes(text))).toEqual([]);
  },
  BROWSER_MS,
);
