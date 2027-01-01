/**
 * Everything of a bar chart is changed on screen (ADR 0336): its axes, its colors and its table of
 * figures. What is chosen is seen at once, it stays when it is saved, and nothing is written in code.
 */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { chartLook, drawnPage, openTool } from "./page-editor";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const editor = es.pages.editor;

async function openEditor(page: Page, options: object, typeVersion: number) {
  const dataset = await prepararSeries(page);
  const box = { x: 0, y: 0, w: 12, h: 4 };
  const { pageId } = await crearPagina(page, dataset, "bars", [
    {
      id: "bars",
      type: "bar-chart",
      typeVersion,
      title: "By day",
      layout: { phone: box, tablet: box, desktop: box },
      options,
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          groupBy: ["dia"],
          measures: [
            { name: "costo", agg: "sum", field: "costo" },
            { name: "margen", agg: "sum", field: "margen" },
          ],
          sort: [{ field: "dia", direction: "asc" }],
        },
        slots: { axis: ["dia"], values: ["costo", "margen"] },
      },
    },
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const chart = drawnPage(page).getByRole("region", { name: "By day", exact: true });
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "By day") })
    .press("Enter");
  await openTool(page, es.pages.strip.look);
  const panel = chartLook(page, "Barras");
  await expect(panel).toBeVisible();
  return { chart, panel };
}

async function openSection(panel: Locator, name: string) {
  const section = panel.getByRole("button", { name, exact: true });
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
}

test("the axes, the colors and the table of figures are changed on the page", async ({ page }) => {
  const { chart, panel } = await openEditor(page, {}, 3);
  const row = (name: string) => chart.getByRole("rowheader", { name });

  // The second one is what the first is measured against: it gets its own rows of figures.
  await panel.getByRole("button", { name: /margen/i }).click();
  await panel.getByRole("combobox", { name: "Qué es" }).selectOption("target");
  await expect(row("Diferencia")).toBeVisible();
  // The goal takes a color too, and the sample beside its figure is of that one.
  const color = panel.getByRole("button", { name: "Color 5 del tema" });
  await panel.getByRole("button", { name: "Color 3 del tema" }).click();
  await expect(chart.locator(".bg-chart-3").first()).toBeVisible();
  await panel.getByRole("button", { name: /costo/i }).click();
  await color.click();
  await expect(color).toHaveAttribute("aria-pressed", "true");

  // What each piece of a bar is, and the room before the first one.
  const lacks = chart.getByText(es.widgets.barChart.short, { exact: true });
  await expect(lacks).toBeVisible();
  await openSection(panel, "Títulos");
  await panel.getByLabel("Nombres y qué es cada color", { exact: true }).click();
  await expect(lacks).toHaveCount(0);
  const first = chart.getByRole("columnheader").nth(1);
  const before = (await first.boundingBox())?.x ?? 0;
  await openSection(panel, "Espacio alrededor del dibujo");
  await panel
    .getByRole("combobox", { name: "A la izquierda" })
    .selectOption({ label: "Muy grande" });
  await expect.poll(async () => (await first.boundingBox())?.x ?? 0).toBeGreaterThan(before);

  // The table: a row that comes, and one that leaves.
  await openSection(panel, "Tabla");
  await panel.getByLabel("Valor con que se compara", { exact: true }).click();
  await expect(row("margen")).toHaveCount(2);
  await panel.getByRole("combobox", { name: "Dónde va" }).selectOption("bottom");
  await expect(chart.getByRole("table")).toHaveCount(1);
  await openSection(panel, "Diferencias");
  await panel.getByRole("textbox", { name: "Nombre de la diferencia" }).fill("Holgura");
  await expect(row("Holgura")).toBeVisible();
  // On its own, the percentage takes the name that was written.
  const how = panel.getByRole("combobox", { name: "Cómo se dice" });
  await how.selectOption("percent");
  await expect(row("vs margen")).toHaveCount(0);
  await expect(row("Holgura")).toBeVisible();
  await how.selectOption("none");
  await expect(row("Holgura")).toHaveCount(0);

  // The axes: the days told apart only go with the figures in columns, which is how one starts.
  await openSection(panel, "Colores");
  const days = panel.getByRole("combobox", { name: "Distinguir días" });
  await days.selectOption({ label: "Sábado y domingo" });
  await openSection(panel, "Ejes");
  await panel.getByRole("combobox", { name: "Dónde van las cifras" }).selectOption("axis");
  await expect(days).toHaveCount(0);
  await expect(chart.getByRole("table")).toHaveCount(0);
  await panel.getByRole("textbox", { name: "Máximo (no corta barras)" }).fill("20000");
  await panel.getByRole("textbox", { name: "Título del eje de valores" }).fill("Pesos");
  await panel.getByLabel("Líneas de fondo", { exact: true }).click();

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(chart.locator("canvas").first()).toBeVisible();
  await expect(chart.getByRole("table")).toHaveCount(0);
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "By day") })
    .press("Enter");
  await openTool(page, es.pages.strip.look);
  await openSection(panel, "Ejes");
  await expect(panel.getByRole("textbox", { name: "Título del eje de valores" })).toHaveValue(
    "Pesos",
  );
  await expect(panel.getByLabel("Líneas de fondo", { exact: true })).not.toBeChecked();
});

test("the parts of a total are asked for or not, and their colors are always said", async ({
  page,
}) => {
  const { chart, panel } = await openEditor(page, { names: ["Cost", "Margin"] }, 3);
  await openSection(panel, "Forma y orden");
  await panel.getByLabel("Apiladas", { exact: true }).click();
  const part = chart.getByRole("button", { name: /^Cost/ });
  await expect(part).toBeVisible();
  await openSection(panel, "Títulos");
  await panel.getByLabel("Partes del total", { exact: true }).click();
  await expect(part).toHaveCount(0);
  await expect(chart.getByText("Cost", { exact: true })).toBeVisible();
});

test("one made before keeps its axis, and takes the new figures when asked", async ({ page }) => {
  const { chart, panel } = await openEditor(page, { names: ["Cost", "Margin"] }, 2);
  await expect(chart.locator("canvas").first()).toBeVisible();
  await expect(chart.getByRole("table")).toHaveCount(0);
  await openSection(panel, "Ejes");
  await panel.getByRole("combobox", { name: "Dónde van las cifras" }).selectOption("columns");
  await expect(chart.getByRole("rowheader", { name: "Cost" })).toBeVisible();
});
