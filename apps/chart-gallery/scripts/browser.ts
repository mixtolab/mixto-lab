/** Abre el sitio armado en un navegador sin ventana y espera a que la galería avise que terminó. */
import type { Browser, Page } from "@playwright/test";
import { chromium } from "@playwright/test";

export const DESKTOP = { width: 1280, height: 800 };
export const PHONE = { width: 390, height: 844 };

export const launch = () => chromium.launch();

export async function openGallery(
  browser: Browser,
  url: string,
  options: { viewport?: typeof DESKTOP; theme?: unknown; scale?: number } = {},
): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({
    viewport: options.viewport ?? DESKTOP,
    ...(options.scale ? { deviceScaleFactor: options.scale } : {}),
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  if (options.theme) {
    await page.addInitScript((theme) => {
      Object.assign(window, { __MIXTO_THEME__: theme });
    }, options.theme);
  }
  await page.goto(url);
  const failures = await page.evaluate(() => window.__gallery?.ready);
  if (!failures) throw new Error(`la galería no arrancó: ${errors.join("; ")}`);
  errors.push(...failures);
  return { page, errors };
}
