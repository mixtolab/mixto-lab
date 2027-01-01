/**
 * A combo is changed on screen (ADR 0361): its bars and its lines each in their list, one drawing
 * over the other or each with its own, and what is said over them. What is chosen is seen at once,
 * and one made before keeps the drawing it had until somebody asks for the new one.
 */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { chartLook, chartStrip, datum } from "./page-editor";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const t = es.pages.panel;
const editor = es.pages.editor;
const w = es.widgets.comboChart;

async function openEditor(page: Page, typeVersion: number) {
  const dataset = await prepararSeries(page);
  const box = { x: 0, y: 0, w: 12, h: 5 };
  const { pageId } = await crearPagina(page, dataset, "both", [
    {
      id: "both",
      type: "combo-chart",
      typeVersion,
      title: "By day",
      layout: { phone: box, tablet: box, desktop: box },
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          groupBy: ["dia"],
          measures: [
            { name: "costo", agg: "sum", field: "costo" },
            { name: "margen", agg: "avg", field: "margen" },
          ],
          sort: [{ field: "dia", direction: "asc" }],
        },
        slots: { axis: ["dia"], bars: ["costo"], lines: ["margen"] },
      },
    },
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const chart = page
    .getByRole("region", { name: editor.previewLabel })
    .getByRole("region", { name: "By day" });
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "By day") })
    .press("Enter");
  await page.getByRole("button", { name: es.pages.strip.look, exact: true }).click();
  const panel = chartLook(page, "Combinado de dos ejes");
  await expect(panel).toBeVisible();
  // Nothing of it is left in the code.
  await expect(panel.getByRole("button", { name: t.seeCode })).toHaveCount(0);
  return { chart, panel };
}

async function openSection(panel: Locator, name: string) {
  const section = panel.getByRole("button", { name, exact: true });
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
}

const drawings = (chart: Locator) => chart.getByRole("figure");
const called = (text: string, series: string) => text.replace("{series}", series);

test("bars and lines have a list each, and their drawings are changed on the page", async ({
  page,
}) => {
  const { chart, panel } = await openEditor(page, 4);
  const row = (name: string) => chart.getByRole("rowheader", { name, exact: true });
  const choose = (name: string, label: string) =>
    panel.getByRole("combobox", { name, exact: true }).selectOption({ label });

  const onTop = panel.getByRole("group", { name: "Arriba van" });

  // Each measure in its drawing, with its figures: the lines go first.
  await expect(drawings(chart)).toHaveCount(2);
  await expect(drawings(chart).first()).toHaveAccessibleName(/^Líneas de /);
  await expect(chart.getByRole("table")).toHaveCount(2);
  await expect(chart.getByText(/^Se mueven (juntas|al revés)$/)).toBeVisible();

  // Another line goes to its own list, with its own name and color; the bars are not touched.
  const strip = es.pages.strip;
  await page
    .getByRole("button", { name: strip.addTo.replace("{slot}", "Líneas"), exact: true })
    .click();
  await datum(page, "venta").click();
  await panel.getByRole("button", { name: /^venta/ }).click();
  await panel.getByRole("textbox", { name: "Nombre en el gráfico" }).fill("Second");
  await expect(row("Second")).toBeVisible();
  await panel.getByRole("button", { name: "Color 5 del tema" }).click();
  await expect(row("Second").locator(".bg-chart-5")).toHaveCount(1);
  await expect(drawings(chart).last()).toHaveAccessibleName(/^Barras de [^,]*$/);
  await chartStrip(page, "By day")
    .getByRole("button", { name: /^Líneas: venta/ })
    .click();
  await page.getByRole("button", { name: strip.remove, exact: true }).click();
  await expect(row("Second")).toHaveCount(0);

  // One over the other, and back with the bars on top.
  await openSection(panel, "Forma");
  await choose("Barras y líneas", "Líneas encima de las barras");
  await expect(drawings(chart)).toHaveCount(1);
  await expect(onTop).toHaveCount(0);
  await choose("Barras y líneas", "Una sobre otra");
  await onTop.getByRole("button", { name: "Las barras" }).click();
  await expect(drawings(chart).first()).toHaveAccessibleName(/^Barras de /);
  await choose("Cifras", "En un eje");
  await expect(chart.getByRole("table")).toHaveCount(0);
  await choose("Cifras", "En una tabla, si caben");

  // What is said over them.
  await openSection(panel, "Títulos");
  await panel.getByRole("switch", { name: "Decir si se mueven juntas" }).click();
  await expect(chart.getByText(/^Se mueven/)).toHaveCount(0);

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(drawings(chart).first()).toHaveAccessibleName(/^Barras de /);
  await expect(chart.getByText(/^Se mueven/)).toHaveCount(0);
});

test("pointing at a column says both measures and whether they moved the same way", async ({
  page,
}) => {
  const { chart } = await openEditor(page, 4);
  const head = chart.getByRole("columnheader").nth(4);
  await head.hover();
  const card = chart.locator("[data-plot-card]");
  await expect(card).toBeVisible();
  await expect(card).toContainText("costo");
  await expect(card).toContainText("margen");
  await expect(card).toContainText(
    /(Subieron|Bajaron) las dos|Una subió y la otra bajó|Cambio desde/,
  );
  // All of it is inside its chart, whatever the height of each drawing.
  const [said, around] = [await card.boundingBox(), await chart.boundingBox()];
  expect((said?.y ?? 0) + (said?.height ?? 0)).toBeLessThanOrEqual(
    (around?.y ?? 0) + (around?.height ?? 0),
  );
});

test("one made before keeps its only drawing with two axes, and takes the new one if asked", async ({
  page,
}) => {
  const { chart, panel } = await openEditor(page, 2);
  await expect(drawings(chart)).toHaveCount(1);
  await expect(drawings(chart)).toHaveAccessibleName(new RegExp(`^${called(w.label, "")}`));
  await expect(chart.getByRole("table")).toHaveCount(0);
  await expect(chart.getByText(/^Se mueven/)).toHaveCount(0);
  await openSection(panel, "Forma");
  await panel
    .getByRole("combobox", { name: "Barras y líneas", exact: true })
    .selectOption({ label: "Una sobre otra" });
  await expect(drawings(chart)).toHaveCount(2);
});
