/**
 * The home of a workspace that already has pages (ADR 0306): the figure of each one without opening
 * it, what is left to publish and the icon each page is recognized by.
 */
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const HOME = `/w/${ESPACIO.direccion}`;

test.beforeEach(async () => {
  await resetInstallation();
});

/** A workspace with the page of the sample, published, and its home in front. */
async function withSample(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  await page.getByRole("button", { name: "Ver con datos de ejemplo" }).click();
  await page.waitForURL(`**${HOME}/p/ventas-de-ejemplo`);
  await page.goto(HOME);
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("on a computer, the home shows the figures of a page and what is left to publish", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSample(page);
  const pages = page.getByRole("region", { name: "Páginas", exact: true });
  const row = pages.getByRole("row").filter({ hasText: "Ventas de ejemplo" });
  await expect(row.getByText("Publicada")).toBeVisible();
  await expect(row.getByText(/\d.*CLP/)).toBeVisible();
  // The strip: the same first figure and the others of the page.
  const strip = page.getByRole("region", { name: "Cifras de Ventas de ejemplo" });
  await expect(strip.getByText("Unidades")).toBeVisible();
  await expect(strip.getByText(/\d.*CLP/).first()).toBeVisible();

  // Another page, not published: it has its place in the tab and among what to review.
  const created = await page.request.post(`/api/w/${ESPACIO.direccion}/pages`, {
    data: {
      name: "A medio hacer",
      slug: "a-medio-hacer",
      icon: "truck",
      document: { schemaVersion: 1, title: "A", datasets: {}, variables: {}, widgets: [] },
    },
  });
  expect(created.status()).toBe(201);
  await page.goto(HOME);
  await expect(
    page.getByRole("region", { name: "Por revisar" }).getByText("A medio hacer es borrador"),
  ).toBeVisible();
  await pages.getByText("Sin publicar 1").click();
  await expect(pages.getByRole("link", { name: "A medio hacer" })).toBeVisible();
  await expect(pages.getByRole("link", { name: "Ventas de ejemplo" })).toHaveCount(0);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("on a phone, the home fits and each page keeps its figure", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await withSample(page);
  const pages = page.getByRole("region", { name: "Páginas", exact: true });
  const row = pages.getByRole("row").filter({ hasText: "Ventas de ejemplo" });
  await expect(row.getByText(/\d.*CLP/)).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("the icon of a page is chosen when renaming it, and stays", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSample(page);
  await page.goto(`${HOME}/pages`);
  const open = async () => {
    await page.getByRole("button", { name: "Más acciones para Ventas de ejemplo" }).click();
    await page.getByRole("menuitem", { name: "Renombrar" }).click();
  };
  await open();
  const chosen = page.getByRole("dialog").getByRole("button", { pressed: true });
  await expect(chosen).toHaveAccessibleName("Tendencia");
  await page.getByRole("dialog").getByRole("button", { name: "Tienda", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await open();
  await expect(chosen).toHaveAccessibleName("Tienda");
});
