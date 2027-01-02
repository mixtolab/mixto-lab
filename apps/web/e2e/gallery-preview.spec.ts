/**
 * A widget chosen in the gallery is seen drawn with its data before it is added (ADR 0373), and
 * looking at it saves nothing.
 */
import { plainColumn } from "@mixto/core";
import es from "../messages/es.json" with { type: "json" };
import { API } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { openTool } from "./page-editor";
import { paintedStretches } from "./painted-parts";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const gallery = es.pages.gallery;
const editor = es.pages.editor;

test("a chart is seen with the data before it is added", async ({ page }) => {
  const dataset = await prepararSeries(page);
  const { pageId } = await crearPagina(page, dataset, "gallery-preview", []);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const saves: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith(`/pages/${pageId}/versions`)) saves.push(request.method());
  });

  await openTool(page, es.pages.strip.newChart);
  await page
    .getByRole("button", { name: gallery.add.replace("{name}", "Dona"), exact: true })
    .click();
  const preview = page.getByRole("region", { name: gallery.preview });
  await expect(preview).toHaveCount(0);
  await page.getByRole("textbox", { name: gallery.title }).fill("Partes inventadas");
  await page.getByRole("combobox", { name: gallery.dataset }).selectOption({ index: 1 });

  // Nothing says which column is the value (ADR 0326): until it is chosen there is nothing to draw.
  await expect(preview).toHaveCount(0);
  await page.getByRole("combobox", { name: `Valor: ${gallery.addField}` }).selectOption("venta");
  await page.getByRole("combobox", { name: `Parte: ${gallery.column}` }).selectOption("region");

  const chart = preview.getByRole("region", { name: "Partes inventadas" });
  await expect(chart.getByText("Total", { exact: true })).toBeVisible();
  // The drawing has its name, each part its line with its figures, and the three are painted.
  const drawing = chart.getByRole("img", { name: es.widgets.donut.label, exact: true });
  await drawing.scrollIntoViewIfNeeded();
  const lines = chart.getByRole("table", { name: es.widgets.donut.label, exact: true });
  for (const part of ["Centro", "Sur", "Norte"]) {
    await expect(lines.getByRole("row", { name: new RegExp(`^${part} .*%`) })).toBeVisible();
  }
  await expect.poll(() => paintedStretches(drawing)).toEqual({ drawn: 3, painted: 3 });
  await page.screenshot({ path: test.info().outputPath("gallery-preview.png") });
  expect(saves).toEqual([]);

  await page.getByRole("button", { name: gallery.confirm }).click();
  await expect(preview).toHaveCount(0);
  await expect(
    page
      .getByRole("region", { name: editor.previewLabel })
      .getByRole("region", { name: "Partes inventadas" }),
  ).toBeVisible();
});

/** Says which numbers can be added up: without it, only a table is proposed (ADR 0326). */
async function declareMeasures(page: Page, dataset: string) {
  const column = (name: string, type: "date" | "text" | "integer") => ({
    ...plainColumn(name, type),
    ...(type === "integer" ? { role: "measure", format: "number", decimals: 0 } : {}),
  });
  const draft = await page.request.put(`${API}/datasets/${dataset}/draft`, {
    data: {
      query: "select dia, region, venta, costo from ventas",
      definition: {
        parameters: [],
        columns: [
          column("dia", "date"),
          column("region", "text"),
          column("venta", "integer"),
          column("costo", "integer"),
        ],
        references: [],
        summaryOf: null,
      },
      expectedRevision: 2,
    },
  });
  expect(draft.status(), await draft.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${dataset}/versions`, {
    data: { publish: true },
  });
  expect(version.status(), await version.text()).toBe(201);
}

test("several charts are seen with the data, and one is chosen by seeing it", async ({ page }) => {
  const dataset = await prepararSeries(page);
  await declareMeasures(page, dataset);
  const { pageId } = await crearPagina(page, dataset, "gallery-compare", []);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const saves: string[] = [];
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith(`/pages/${pageId}/versions`)) saves.push(request.method());
    if (request.url().endsWith(`/pages/${pageId}/draft`)) asked.push(request.method());
  });

  // An empty page draws some of its own, and asks for them: what is counted is what the list asks.
  await page.waitForLoadState("networkidle");
  asked.length = 0;
  await openTool(page, es.pages.strip.newChart);
  await page.getByRole("button", { name: gallery.see }).click();
  await expect(page.getByRole("combobox", { name: gallery.dataset })).toBeFocused();
  expect(asked).toEqual([]);
  await page.getByRole("combobox", { name: gallery.dataset }).selectOption({ index: 1 });

  // Its own button and not those a chart has inside, whose names may start the same way.
  const offered = page
    .getByRole("listitem")
    .locator(":scope > button")
    .filter({ hasText: gallery.choose.replace("{name}", "") });
  await expect(offered.nth(2)).toBeAttached();
  const all = await offered.count();
  console.log((await offered.allTextContents()).join(" | "));
  const first = page.getByRole("region", { name: /con tus datos$/ }).first();
  await expect(first.getByRole("article")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("gallery-compare.png") });
  // Only what has been in view was asked for, not every chart of the list.
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.length).toBeLessThan(all);

  // Every one of them is drawn once someone goes to it, and none says it cannot be.
  for (let i = 0; i < all; i += 1) {
    await offered.nth(i).scrollIntoViewIfNeeded();
    const item = offered.nth(i).locator("..");
    await expect(item.getByRole("article")).toBeVisible();
    await expect(item.getByText(gallery.previewInvalid)).toHaveCount(0);
    await expect(item.getByText(gallery.previewFailed)).toHaveCount(0);
  }
  await page.screenshot({ path: test.info().outputPath("gallery-compare-end.png") });

  const chosen = offered.nth(all - 1);
  const label = (await chosen.textContent()) ?? "";
  await chosen.click();
  // It starts with the data it was seen with, already drawn.
  await expect(page.getByRole("combobox", { name: gallery.dataset })).not.toHaveValue("");
  await expect(page.getByRole("region", { name: gallery.preview })).toBeVisible();
  await page.getByRole("button", { name: gallery.back }).click();
  await expect(page.getByRole("button", { name: label, exact: true })).toBeFocused();
  expect(saves).toEqual([]);

  await page.getByRole("button", { name: label, exact: true }).click();
  await page.getByRole("button", { name: gallery.confirm }).click();
  await expect(page.getByRole("button", { name: gallery.see })).toBeVisible();
  await expect.poll(() => saves.length).toBe(1);
});
