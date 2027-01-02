/**
 * What the editor of a page and that of a model say on their own does not move what is being looked
 * at (ADR 0427): not when it is saved, not when saving fails, not when the page is seen with other
 * values. A failure is read whole, over nothing.
 */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { armarModelo, mapa, publicarVentas } from "./modelos";
import { drawnPage } from "./page-editor";

const HOME = `/w/${ESPACIO.direccion}`;
const FUENTE = { nombre: "recorrido_avisos_quietos", clave: "clave-inventada-avisos-5521" };
const { editor } = es.pages;

test.beforeEach(async () => {
  await resetInstallation();
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

/** Where something is once nothing on the screen is on its way anywhere. */
async function placeOf(page: Page, what: Locator) {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.getAnimations().filter(({ playState }) => playState === "running").length,
      ),
    )
    .toBe(0);
  return await what.boundingBox();
}

/** It is on the screen from edge to edge, and what is being looked at ends where it starts. */
async function readWhole(page: Page, said: Locator): Promise<void> {
  const [box, size] = [await said.boundingBox(), page.viewportSize()];
  if (box === null || size === null) throw new Error("nothing to measure");
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  // Nothing is drawn over it: what is at its center is its own.
  expect(
    await said.evaluate((own) => {
      const { x, y, width, height } = own.getBoundingClientRect();
      return own.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }),
  ).toBe(true);
  const above = await said.evaluate((own) => {
    const foot = own.closest("[data-mx-foot]");
    return foot?.previousElementSibling?.getBoundingClientRect().bottom ?? null;
  });
  // With the whole frame in sight, one ends where the other starts; on a phone the page goes on
  // under the line, and is scrolled.
  if (size.width >= 1024) expect(above).toBeLessThanOrEqual(box.y);
}

/** The editor of the sample page: another value, a save that fails and one that does not. */
async function walkPage(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  await page.getByRole("button", { name: "Ver con datos de ejemplo" }).click();
  await page.waitForURL(`**${HOME}/p/metas-del-trimestre`);
  await page.getByRole("link", { name: es.viewer.edit, exact: true }).click();
  const drawn = drawnPage(page);
  const first = drawn.locator("[data-mx-cell]").first();
  const stores = drawn.getByRole("region", { name: "Tiendas", exact: true });
  await expect(stores.getByRole("button", { name: "Norte" })).toBeVisible();
  await expect(drawn.getByText("Cargando datos…")).toHaveCount(0);

  // Seen with another value, the way back comes up and nothing goes down.
  const north = stores.getByRole("button", { name: "Norte" });
  await north.scrollIntoViewIfNeeded();
  const atFirst = await placeOf(page, first);
  await north.click();
  const back = page.getByRole("button", { name: es.viewer.variables.reset, exact: true });
  await expect(back).toBeVisible();
  expect(await placeOf(page, first)).toEqual(atFirst);
  await readWhole(page, back);

  // What is made wider is the last one, so the first keeps its place by itself.
  const last = drawn.getByRole("region", { name: "Última semana", exact: true });
  await last.scrollIntoViewIfNeeded();
  const grow = es.pages.arrange.resize.replace("{name}", "Última semana");
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Última semana") })
    .focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: grow }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByText(editor.unsaved)).toBeVisible();

  // It could not be saved: it is said whole, and the page stays.
  await page.route("**/pages/*/versions", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 500, body: "{}" })
      : route.fallback(),
  );
  const save = page.getByRole("button", { name: editor.save, exact: true });
  // On a phone the bar goes up with the page: reaching for its button is not the page moving.
  await save.scrollIntoViewIfNeeded();
  const before = await placeOf(page, first);
  await save.click();
  const failed = page.getByRole("alert").filter({ hasText: editor.failed });
  await expect(failed).toBeVisible();
  expect(await placeOf(page, first)).toEqual(before);
  await readWhole(page, failed);
  await page.screenshot({ path: test.info().outputPath("failed.png"), scale: "css" });

  // Saved, the bar says it, a screen reader hears it and the page stays.
  await page.unroute("**/pages/*/versions");
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await expect(page.getByText(editor.savedState.replace("{number}", "2"))).toBeVisible();
  await expect(failed).toBeHidden();
  expect(await placeOf(page, first)).toEqual(before);
  await page.screenshot({ path: test.info().outputPath("saved.png"), scale: "css" });
}

test("on a computer, what the editor of a page says leaves its charts where they were", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await walkPage(page);
});

test("on a phone, what the editor of a page says leaves its charts where they were", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await walkPage(page);
});

/** The editor of a model, with a save that fails and one that does not. */
async function walkModel(page: Page, size: (page: Page) => Promise<void>): Promise<void> {
  // It is built with room: what is measured is what comes after.
  await page.setViewportSize({ width: 1440, height: 900 });
  await completarPrimerArranque(page);
  await publicarVentas(page, FUENTE);
  await armarModelo(page);
  await size(page);
  await page.reload();
  const table = mapa(page).getByRole("article", { name: "Ventas", exact: true });
  await expect(table).toBeVisible();

  await table.getByRole("button", { name: "tienda", exact: true }).click();
  const name = es.models.map.cutName.replace("{name}", "tienda");
  await page.getByRole("textbox", { name }).fill("Tienda");
  const save = page.getByRole("button", { name: es.models.editor.saveDraft, exact: true });
  await expect(save).toBeEnabled();
  // The chart of the field comes over the map on a phone: until it is drawn, nothing is measured.
  await expect(page.getByRole("main").getByText("Bahía", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(es.models.map.reading, { exact: true })).toHaveCount(0);
  await save.scrollIntoViewIfNeeded();

  await page.route("**/draft", (route) =>
    route.request().method() === "PUT"
      ? route.fulfill({ status: 500, body: "{}" })
      : route.fallback(),
  );
  const before = await placeOf(page, table);
  await save.click();
  const failed = page.getByRole("main").getByRole("alert");
  await expect(failed).toBeVisible();
  expect(await placeOf(page, table)).toEqual(before);
  await readWhole(page, failed);

  await page.unroute("**/draft");
  await save.click();
  await expect(
    page.getByRole("status").filter({ hasText: es.models.editor.draftSaved }),
  ).toBeVisible();
  await expect(failed).toBeHidden();
  expect(await placeOf(page, table)).toEqual(before);
}

test("on a computer, what the editor of a model says leaves its map where it was", async ({
  page,
}) => {
  await walkModel(page, (own) => own.setViewportSize({ width: 1440, height: 900 }));
});

test("on a phone, what the editor of a model says leaves its map where it was", async ({
  page,
}) => {
  await walkModel(page, (own) => own.setViewportSize({ width: 390, height: 844 }));
});
