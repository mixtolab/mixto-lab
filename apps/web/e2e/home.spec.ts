/**
 * The home of a workspace that already has pages (ADR 0306): the figures of one with its
 * chart, what is left to do and the icon each page is recognized by.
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

const sample = (page: Page) => page.getByRole("region", { name: "Ventas de ejemplo", exact: true });
const list = (page: Page) => page.getByRole("region", { name: "Tus páginas" });
const todo = (page: Page) => page.getByRole("region", { name: "Por resolver" });

/** Saves a page through the door the editor uses. */
async function newPage(page: Page, name: string, slug: string, document: unknown) {
  const created = await page.request.post(`/api/w/${ESPACIO.direccion}/pages`, {
    data: { name, slug, icon: "truck", document },
  });
  expect(created.status()).toBe(201);
  const { page: made, version } = (await created.json()) as {
    page: { id: string };
    version: { id: string };
  };
  return { id: made.id, versionId: version.id };
}
const EMPTY = { schemaVersion: 1, title: "A", datasets: {}, variables: {}, widgets: [] };

test("on a computer, a figure of the page in sight chooses what the chart shows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSample(page);
  const lead = sample(page);
  await expect(lead.getByRole("button", { name: /Venta.*CLP/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // The chart says its values in a table, for whoever does not see it.
  await expect(lead.getByRole("table", { name: "Venta", exact: true })).toBeAttached();
  await lead.getByRole("button", { name: /Unidades/ }).click();
  await expect(lead.getByRole("table", { name: "Unidades", exact: true })).toBeAttached();
  await expect(lead.getByRole("table")).toHaveCount(1);
  await lead.getByRole("link", { name: "Abrir" }).click();
  await page.waitForURL(`**${HOME}/p/ventas-de-ejemplo`);
});

test("a page without figures is shown by its first chart, drawn like in its page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSample(page);
  const api = `/api/w/${ESPACIO.direccion}/pages`;
  const [first] = (await (await page.request.get(api)).json()) as { id: string }[];
  const { document } = (await (await page.request.get(`${api}/${first?.id}`)).json()) as {
    document: { title: string; widgets: { id: string }[] };
  };
  const { id, versionId } = await newPage(page, "Solo gráficos", "solo-graficos", {
    ...document,
    title: "Solo gráficos",
    widgets: document.widgets.filter((one) => one.id !== "indicators"),
  });
  const published = await page.request.post(`${api}/${id}/versions/${versionId}/publish`, {
    data: {},
  });
  expect(published.ok()).toBe(true);
  await page.goto(HOME);
  const row = list(page).getByRole("button", { name: "Solo gráficos" });
  await row.click();
  await expect(row).toHaveAttribute("aria-pressed", "true");
  const lead = page.getByRole("region", { name: "Solo gráficos", exact: true });
  await expect(lead.locator("canvas").first()).toBeVisible();
  // It has no figures: neither in sight nor in its row.
  await expect(
    list(page).getByRole("listitem").filter({ hasText: "Solo gráficos" }),
  ).not.toHaveText(/\d/);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("what is left to publish is published from the home", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSample(page);
  await newPage(page, "A medio hacer", "a-medio-hacer", EMPTY);
  const { id, versionId } = await newPage(page, "Despachos", "despachos", EMPTY);
  const api = `/api/w/${ESPACIO.direccion}/pages/${id}`;
  const first = await page.request.post(`${api}/versions/${versionId}/publish`, { data: {} });
  expect(first.ok()).toBe(true);
  const second = await page.request.post(`${api}/versions`, {
    data: { document: EMPTY, baseNumber: 1 },
  });
  expect(second.status()).toBe(201);
  await page.goto(HOME);
  await expect(todo(page).getByText("Termina A medio hacer")).toBeVisible();
  const row = list(page).getByRole("listitem").filter({ hasText: "Despachos" });
  await expect(row.getByText("Tiene cambios sin publicar")).toBeVisible();
  const answer = page.waitForResponse((one) => one.url().endsWith("/publish"));
  await todo(page).getByRole("button", { name: "Publicar" }).click();
  expect((await answer).status()).toBe(200);
  await expect(todo(page).getByRole("listitem").filter({ hasText: "Despachos" })).toHaveCount(0);
  await expect(row.getByText("Tiene cambios sin publicar")).toHaveCount(0);
  const after = (await (await page.request.get(api)).json()) as {
    published: { number: number };
  };
  expect(after.published.number).toBe(2);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("on a phone, the home fits and each page keeps its figure", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await withSample(page);
  await expect(list(page).getByText(/\d.*CLP/)).toBeVisible();
  await expect(sample(page).getByText("Unidades")).toBeVisible();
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
