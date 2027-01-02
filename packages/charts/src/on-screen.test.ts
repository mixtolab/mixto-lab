/**
 * In Chromium: what a browser lets go of in a canvas nobody is looking at is drawn again on coming back to it, and
 * with the pixels of the screen it is on.
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { OnScreen } from "./testing/on-screen-page";

/** Bundling and opening a browser is the work this test needs (ADR 0207). */
const BROWSER_MS = 60_000;

let browser: Browser;
let code: string;
let page: Page;
beforeAll(async () => {
  const [opened, result] = await Promise.all([
    chromium.launch(),
    build({
      entryPoints: [fileURLToPath(new URL("./testing/on-screen-page.ts", import.meta.url))],
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    }),
  ]);
  browser = opened;
  code = result.outputFiles[0]?.text ?? "";
}, BROWSER_MS);
afterAll(() => browser.close());

/** Calls the page: what goes through has to be written in it. */
const ask = <Key extends keyof OnScreen>(what: Key, ...args: Parameters<OnScreen[Key]>) =>
  page.evaluate(
    ([name, given]) => {
      const screen = Reflect.get(window, "__screen") as Record<
        string,
        (...all: unknown[]) => unknown
      >;
      return screen[name]?.(...given);
    },
    [what, args] as const,
  ) as Promise<ReturnType<OnScreen[Key]>>;

beforeEach(async () => {
  page = await browser.newPage();
  await page.setContent("<!doctype html><meta charset=utf-8><body></body>");
  await page.addScriptTag({ content: code });
  const { length } = await page.evaluate(() => document.createElement("canvas").toDataURL());
  await expect.poll(async () => (await ask("drawn")).length).toBeGreaterThan(length);
  return () => page.close();
}, BROWSER_MS);

it("al volver a la página, el gráfico se dibuja entero otra vez", async () => {
  const before = await ask("drawn");
  await ask("turn", "hidden");
  await ask("lose");
  expect(await ask("drawn")).not.toBe(before);
  await ask("turn", "visible");
  expect(await ask("drawn")).toBe(before);
});

it("mientras nadie lo mira no se gasta en dibujarlo", async () => {
  await ask("lose");
  const blank = await ask("drawn");
  await ask("turn", "hidden");
  expect(await ask("drawn")).toBe(blank);
});

it("si el navegador devuelve el lienzo vacío, se dibuja otra vez", async () => {
  const before = await ask("drawn");
  await ask("lose");
  await ask("restore");
  expect(await ask("drawn")).toBe(before);
});

it("al pasar a una pantalla con más píxeles, se dibuja con los de esa", async () => {
  expect(new Set(await ask("widths"))).toEqual(new Set([400]));
  const session = await page.context().newCDPSession(page);
  // The browser only tells of it if the window changes size too, as it does when it is moved or zoomed.
  const moveTo = (deviceScaleFactor: number, width: number) =>
    session.send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 600,
      mobile: false,
      deviceScaleFactor,
    });
  await moveTo(2, 800);
  await expect.poll(async () => new Set(await ask("widths"))).toEqual(new Set([800]));
  // And again: it goes on listening after the first change.
  await moveTo(3, 700);
  await expect.poll(async () => new Set(await ask("widths"))).toEqual(new Set([1200]));
});

it("lo que se abrió fuera de la vista con menos píxeles toma los de la pantalla al verse", async () => {
  await page.evaluate(() => Reflect.defineProperty(window, "devicePixelRatio", { value: 2 }));
  await ask("turn", "visible");
  expect(await ask("widths")).toEqual([800]);
});

it("un gráfico que ya se quitó no vuelve a aparecer", async () => {
  await ask("dispose");
  await ask("turn", "hidden");
  await ask("turn", "visible");
  expect(await ask("widths")).toEqual([]);
});
