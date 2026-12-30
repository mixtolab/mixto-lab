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
  await page.waitForURL(`**${HOME}/p/metas-del-trimestre`);
  await page.goto(HOME);
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const sample = (page: Page) =>
  page.getByRole("region", { name: "Metas del trimestre", exact: true });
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

const PAGES = `/api/w/${ESPACIO.direccion}/pages`;
interface SampleDocument {
  readonly widgets: readonly {
    readonly id: string;
    readonly data?: { readonly extra?: Record<string, { readonly shape: object }> };
  }[];
}
/** Publishes another page, made from that of the sample. */
async function fromSample(
  page: Page,
  title: string,
  slug: string,
  change: (widgets: SampleDocument["widgets"]) => readonly unknown[],
): Promise<void> {
  const [first] = (await (await page.request.get(PAGES)).json()) as { id: string }[];
  const { document } = (await (await page.request.get(`${PAGES}/${first?.id}`)).json()) as {
    document: SampleDocument;
  };
  const { id, versionId } = await newPage(page, title, slug, {
    ...document,
    title,
    widgets: change(document.widgets),
  });
  const published = await page.request.post(`${PAGES}/${id}/versions/${versionId}/publish`, {
    data: {},
  });
  expect(published.ok()).toBe(true);
}
const EMPTY = { schemaVersion: 1, title: "A", datasets: {}, variables: {}, widgets: [] };

test("on a computer, a figure of the page in sight chooses what the chart shows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSample(page);
  // The figures of the sample go with a table: these ones bring their history, week by week.
  await fromSample(page, "Con historia", "con-historia", (widgets) =>
    widgets.map((one) =>
      one.id !== "indicators"
        ? one
        : {
            ...one,
            options: { indicators: [{ label: "Venta" }, { label: "Meta" }] },
            data: {
              ...one.data,
              slots: { values: ["venta", "meta"] },
              extra: {
                trend: {
                  shape: one.data?.extra?.steps?.shape,
                  slots: { axis: ["semana"], values: ["venta", "meta"] },
                },
              },
            },
          },
    ),
  );
  await page.goto(HOME);
  await list(page).getByRole("button", { name: "Con historia" }).click();
  const lead = page.getByRole("region", { name: "Con historia", exact: true });
  await expect(lead.getByRole("button", { name: /Venta.*CLP/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // The chart says its values in a table, for whoever does not see it.
  await expect(lead.getByRole("table", { name: "Venta", exact: true })).toBeAttached();
  await lead.getByRole("button", { name: /Meta/ }).click();
  await expect(lead.getByRole("table", { name: "Meta", exact: true })).toBeAttached();
  await expect(lead.getByRole("table")).toHaveCount(1);
  await lead.getByRole("link", { name: "Abrir" }).click();
  await page.waitForURL(`**${HOME}/p/con-historia`);
});

test("the page of the sample is shown by its figures and its stores", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSample(page);
  const lead = sample(page);
  await expect(lead.getByText("De la meta").first()).toBeVisible();
  await expect(lead.getByRole("table").getByText("Costa")).toBeVisible();
  // Here a store opens nothing: there is no other widget it could change.
  await expect(lead.getByRole("table").getByRole("button")).toHaveCount(0);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("a page without figures is shown by its first chart, drawn like in its page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSample(page);
  await fromSample(page, "Solo gráficos", "solo-graficos", (widgets) =>
    widgets.filter((one) => one.id === "weeks"),
  );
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
  await expect(sample(page).getByText("De la meta").first()).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test("the icon of a page is chosen when renaming it, and stays", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withSample(page);
  await page.goto(`${HOME}/pages`);
  const open = async () => {
    await page.getByRole("button", { name: "Más acciones para Metas del trimestre" }).click();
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
