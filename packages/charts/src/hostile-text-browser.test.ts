/**
 * That of `hostile-text.test.ts`, in Chromium and on canvas (ADR 0218): Node's vector drawing
 * measures texts with its own sum, and in a browser the canvas measures them. The layer is bundled
 * with the patched library, as the app loads it, and draws each case on a blank page, without the
 * app or its servers.
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { HostileReport } from "./testing/hostile-page";
import { HOSTILE_TEXTS } from "./testing/hostile-text";

/** Bundling and opening a browser is the work this test needs (ADR 0207). */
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
    // The text gets drawn: each key was painted on the canvas.
    expect(HOSTILE_TEXTS.filter((text) => !report.painted.includes(text))).toEqual([]);
  },
  BROWSER_MS,
);
