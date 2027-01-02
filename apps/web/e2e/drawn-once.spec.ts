/**
 * What the server sends in parts is taken as it came. If something over it changes before React gets
 * to it, all of it is thrown away, drawn again and asked for again. It happened only with the keys of
 * a Mac, which are not known until the page is in the browser.
 */
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararVentas, WIDGETS_INDICADORES } from "./indicadores";
import { crearPagina } from "./visor";

test.beforeEach(async () => {
  await resetInstallation();
});

/** How many copies of the same cell were in the page at once, at most, since it opened. */
async function watchCells(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
    const seen = window as unknown as { copies: number };
    seen.copies = 0;
    new MutationObserver(() => {
      const ids = [...document.querySelectorAll("[data-mx-cell]")].map((cell) =>
        cell.getAttribute("data-mx-cell"),
      );
      seen.copies = Math.max(seen.copies, ids.length - new Set(ids).size);
    }).observe(document, { childList: true, subtree: true });
  });
}

test("a page is drawn once and asks for its data once, also with the keys of a Mac", async ({
  page,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "once", WIDGETS_INDICADORES);
  await watchCells(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/data")) asked.push(request.url());
  });
  await page.goto(`/w/${ESPACIO.direccion}/p/once`);
  await expect(page.getByRole("button", { name: "Buscar o ir a…" })).toContainText("⌘");
  await expect(page.locator("[data-mx-cell] dd").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => (window as unknown as { copies: number }).copies)).toBe(0);
  expect(asked).toHaveLength(1);
});
