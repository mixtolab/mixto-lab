/**
 * «See it with sample data» from the home of an empty workspace (ADR 0304): one click, and the page
 * is published and drawn. The figures are read from the file the sample itself says it uses.
 */
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const HOME = `/w/${ESPACIO.direccion}`;
const TITLES = [
  "Venta por semana y su meta",
  "Tiendas",
  "Venta por canal",
  "Venta por categoría",
  "Productos",
];

test.beforeEach(async () => {
  await resetInstallation();
});

async function openSample(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Ver con datos de ejemplo" }).click();
  await page.waitForURL(`**${HOME}/p/ventas-de-ejemplo`);
  await expect(page.getByRole("heading", { level: 1, name: "Ventas de ejemplo" })).toBeVisible();
  // Each widget asks for its data when it comes into sight.
  for (const title of TITLES) {
    const widget = page.getByRole("region", { name: title, exact: true });
    await widget.scrollIntoViewIfNeeded();
    await expect(widget.getByText("Cargando datos…")).toHaveCount(0);
  }
  // The best seller of the table: the data arrived.
  await expect(page.getByText("Taladro").filter({ visible: true }).first()).toBeVisible();
}

/** From the home of an empty workspace to the page, and back to a home that offers it no more. */
async function walk(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  await expect(page.getByRole("button", { name: "Ver con datos de ejemplo" })).toBeVisible();
  await openSample(page);
  // No widget says it failed, and nothing goes off to the side.
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(sideways).toBeLessThanOrEqual(0);

  await page.goto(HOME);
  await expect(page.getByRole("link", { name: /Ventas de ejemplo/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Ver con datos de ejemplo" })).toHaveCount(0);
}

test("on a computer, one click leaves a drawn page and the home stops offering it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await walk(page);
});

test("on a phone, one click leaves a drawn page and the home stops offering it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await walk(page);
});

test("a filter changes the figures of the whole page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await completarPrimerArranque(page);
  await openSample(page);
  const channels = page.getByRole("region", { name: "Venta por canal", exact: true });
  const before = await channels.getByRole("list").textContent();
  await page.getByRole("button", { name: "Tienda: Todas" }).click();
  await page.getByRole("button", { name: "Norte", exact: true }).click();
  await expect(channels.getByRole("list")).not.toHaveText(before ?? "");
});
