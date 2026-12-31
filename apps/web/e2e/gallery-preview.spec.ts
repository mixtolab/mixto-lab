/**
 * A widget chosen in the gallery is seen drawn with its data before it is added (ADR 0373), and
 * looking at it saves nothing.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { coloresDelLienzo, prepararSeries } from "./series";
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
  // The total is HTML: the ring is on the canvas, which is drawn once it is in view.
  await chart.getByRole("figure").scrollIntoViewIfNeeded();
  await expect(chart.getByRole("listitem")).toHaveCount(3);
  await expect.poll(() => coloresDelLienzo(page, "Partes inventadas")).toBeGreaterThan(3);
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
