/**
 * Configuring a chart on screen (ADR 0329, 0388): it is clicked on the page, what it shows is changed
 * from the data beside it, each change is seen without saving, it can be undone, and only what is
 * saved is what the published page shows.
 */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { chartLook, chartStrip, dataList, datum, drawnPage } from "./page-editor";
import { crearPagina, prepararDataset, rutaDe } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const t = es.pages.panel;
const strip = es.pages.strip;
const editor = es.pages.editor;

/** A page with a line of each version: the one of today and an earlier one. */
async function openEditor(page: Page) {
  const dataset = await prepararDataset(page);
  const line = (id: string, title: string, y: number, typeVersion: number) => {
    const box = { x: 0, y, w: 12, h: 3 };
    return {
      id,
      type: "line-chart",
      typeVersion,
      title,
      layout: { phone: box, tablet: box, desktop: box },
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          groupBy: ["tienda"],
          measures: [{ name: "venta", agg: "sum", field: "venta" }],
          sort: [{ field: "tienda", direction: "asc" }],
        },
        slots: { axis: ["tienda"], values: ["venta"] },
      },
    };
  };
  const { pageId } = await crearPagina(page, dataset, "charts", [
    line("today", "Of today", 0, 6),
    line("earlier", "Of an earlier version", 3, 3),
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  await expect(page.getByRole("region", { name: editor.previewLabel })).toBeVisible();
}

const chart = (page: Page, name: string) => drawnPage(page).getByRole("region", { name });
const settings = (page: Page) => chartLook(page, "Línea y área");
const look = (page: Page) => page.getByRole("button", { name: strip.look, exact: true });
const VALUES = "Valores";

/** Another line with the same column: its place is asked for, and it is taken from the list. */
async function addLine(page: Page, name: string) {
  const asked = strip.addTo.replace("{slot}", VALUES);
  await page.getByRole("button", { name: asked, exact: true }).click();
  await expect(dataList(page).getByText(VALUES, { exact: true }).first()).toBeVisible();
  await datum(page, "venta").click();
  await settings(page)
    .getByRole("button", { name: /^venta/, expanded: false })
    .last()
    .click();
  await settings(page).getByRole("textbox", { name: "Nombre en el gráfico" }).fill(name);
}

const canvasOf = (cell: Locator) =>
  cell
    .locator("canvas")
    .first()
    .evaluate((one) => (one as HTMLCanvasElement).toDataURL());

/** Only the lines are open at first: the rest is opened by its name. */
async function openSection(page: Page, name: string) {
  const section = settings(page).getByRole("button", { name, exact: true });
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
}

test("a chart is clicked, changes at once, is undone and is saved when asked", async ({ page }) => {
  await openEditor(page);
  const today = chart(page, "Of today");
  await today.locator("canvas").first().click();
  // What it shows is said over the page and marked in the list; how it looks is opened on purpose.
  await expect(chartStrip(page, "Of today")).toBeVisible();
  await expect(datum(page, "tienda")).toHaveAttribute("aria-pressed", "true");
  await expect(datum(page, "venta")).toHaveAttribute("aria-pressed", "true");
  await expect(settings(page)).toHaveCount(0);
  await look(page).click();
  await expect(settings(page)).toBeVisible();

  // A second line, with its name and its color: its row of figures says both.
  const average = today.getByRole("rowheader", { name: "Average" });
  await addLine(page, "Average");
  await expect(average).toBeVisible();
  await settings(page).getByRole("button", { name: "Color 5 del tema" }).click();
  await expect(average.locator(".bg-chart-5")).toHaveCount(1);
  await expect(page.getByText(editor.unsaved, { exact: true })).toBeVisible();

  // Undone step by step up to what was saved, and done again.
  const undo = page.getByRole("button", { name: editor.undo });
  const redo = page.getByRole("button", { name: editor.redo });
  for (let step = 0; step < 3; step += 1) await undo.click();
  await expect(undo).toBeDisabled();
  await expect(page.getByText(editor.unsaved, { exact: true })).toBeHidden();
  await expect(today.getByText("Average")).toHaveCount(0);
  for (let step = 0; step < 3; step += 1) await redo.click();
  await expect(redo).toBeDisabled();
  await expect(average).toBeVisible();

  // Closing leaves the keyboard where it was, and what is touched starts another chart.
  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);
  await expect(page.getByText(strip.hint)).toBeVisible();
  await expect(
    page.getByRole("button", { name: es.viewer.configure.replace("{name}", "Of today") }),
  ).toBeFocused();

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  // Whoever reads goes on with the published version until it is published.
  await page.goto(rutaDe("charts"));
  await expect(page.getByRole("region", { name: "Of today" })).toBeVisible();
  await expect(page.getByText("Average")).toHaveCount(0);
});

test("one of an earlier version is configured too, with the keyboard", async ({ page }) => {
  await openEditor(page);
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Of an earlier version") })
    .press("Enter");
  // The keyboard goes on from what the chart shows.
  await expect(chartStrip(page, "Of an earlier version")).toBeFocused();
  await look(page).press("Enter");
  const panel = settings(page);
  await expect(panel).toBeVisible();
  // It keeps what it had: that version was filled without saying so.
  await openSection(page, "Aspecto de las líneas");
  await expect(panel.getByRole("combobox", { name: "Relleno bajo las líneas" })).toHaveValue(
    "filled",
  );
  await panel.getByRole("textbox", { name: t.title }).fill("With another title");
  await expect(chart(page, "With another title")).toBeVisible();
});

test("the axes, the figures and the lines are changed without any code", async ({ page }) => {
  await openEditor(page);
  const today = chart(page, "Of today");
  await today.locator("canvas").first().click();
  await look(page).click();
  const panel = settings(page);
  const choose = (name: string, label: string) =>
    panel.getByRole("combobox", { name, exact: true }).selectOption({ label });
  const field = (name: string) => panel.getByRole("textbox", { name, exact: true });

  // As tall as it is asked for, and what goes under it makes room.
  const height = async () => (await today.boundingBox())?.height ?? 0;
  const first = await height();
  await choose("Alto", "8 filas");
  await expect.poll(height).toBeGreaterThan(first + 100);
  await choose("Alto", "4 filas");

  // The figures, all under the chart and without the row of the values.
  await openSection(page, "Tabla");
  const value = today.getByRole("rowheader", { name: "venta" });
  const isBelow = async () => {
    const [plot, figures] = await Promise.all([
      today.locator("canvas").first().boundingBox(),
      value.boundingBox(),
    ]);
    return (figures?.y ?? 0) > (plot?.y ?? 0);
  };
  expect(await isBelow()).toBe(false);
  await choose("Dónde va", "Toda abajo del gráfico");
  await expect.poll(isBelow).toBe(true);
  await panel.getByRole("switch", { name: "Fila con los valores" }).click();
  await expect(value).toHaveCount(0);
  await panel.getByRole("switch", { name: "Fila con los valores" }).click();
  await expect(value).toBeVisible();

  // The room around the drawing: the table and the plot keep sharing their columns.
  await openSection(page, "Espacio alrededor del dibujo");
  const widthOf = async () => (await value.boundingBox())?.width ?? 0;
  const lastFigure = value.locator("xpath=following-sibling::td[last()]");
  const rightOf = async () => {
    const box = await lastFigure.boundingBox();
    return (box?.x ?? 0) + (box?.width ?? 0);
  };
  const [names, right] = [await widthOf(), await rightOf()];
  await choose("A la izquierda", "Muy grande");
  await expect.poll(widthOf).toBeGreaterThan(names + 20);
  await choose("A la derecha", "Grande");
  await expect.poll(rightOf).toBeLessThan(right - 40);
  const drawing = await canvasOf(today);
  await choose("Arriba", "Grande");
  await expect.poll(() => canvasOf(today)).not.toBe(drawing);
  for (const side of ["Arriba", "A la izquierda", "A la derecha"]) await choose(side, "Automático");
  await expect.poll(widthOf).toBeCloseTo(names, 0);

  // The axis: what it is called, only while there is one, and where it ends.
  await openSection(page, "Ejes");
  await expect(field("Título del eje de valores")).toHaveCount(0);
  await openSection(page, "Cifras");
  await choose("Dónde van las cifras", "En un eje");
  await expect(value).toHaveCount(0);
  await expect(field("Título del eje de valores")).toBeVisible();
  const before = await canvasOf(today);
  await field("Máximo").fill("5000000");
  await field("Máximo").press("Tab");
  await expect.poll(() => canvasOf(today)).not.toBe(before);
  // A written minimum rules over where the axis starts, which is no longer asked.
  const start = panel.getByRole("combobox", { name: "Dónde empieza", exact: true });
  await expect(start).toHaveValue("auto");
  await field("Mínimo").fill("1000");
  await field("Mínimo").press("Tab");
  await expect(start).toHaveCount(0);

  // Two lines change places, and each one keeps its name.
  await addLine(page, "Second");
  const lines = () => today.getByRole("listitem").allTextContents();
  await expect.poll(lines).toEqual(["venta", "Second"]);
  await panel.getByRole("button", { name: t.moveUp, exact: true }).click();
  await expect.poll(lines).toEqual(["Second", "venta"]);
});

test("one that still has something in the code is changed on screen, and says what is left", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  const box = { x: 0, y: 0, w: 12, h: 4 };
  const { pageId } = await crearPagina(page, dataset, "a-table", [
    {
      id: "shops",
      type: "table",
      typeVersion: 1,
      title: "Shops",
      layout: { phone: box, tablet: box, desktop: box },
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          groupBy: ["tienda"],
          measures: [{ name: "venta", agg: "sum", field: "venta" }],
        },
        slots: { columns: ["tienda", "venta"] },
      },
    },
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Shops") })
    .press("Enter");
  await look(page).click();
  const panel = chartLook(page, "Tabla");
  // What no control changes yet is said by its name, with the way to it.
  await expect(
    panel.getByText(t.restInCode.replace("{options}", "ajustes de cada columna")),
  ).toBeVisible();
  await expect(panel.getByRole("button", { name: t.seeCode })).toBeVisible();
  await panel.getByRole("textbox", { name: t.title }).fill("Every shop");
  await expect(chart(page, "Every shop")).toBeVisible();
});

test("changes recovered on coming back can be discarded, and that is undone too", async ({
  page,
}) => {
  await openEditor(page);
  const title = page.getByRole("region", { name: "By the week" });
  await page.getByRole("region", { name: "Of today" }).locator("canvas").first().click();
  await look(page).click();
  await settings(page).getByRole("textbox", { name: es.pages.panel.title }).fill("By the week");
  await expect(title).toBeVisible();

  // The browser warns on leaving with something unsaved.
  page.on("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(page.getByText(editor.recovered)).toBeVisible();
  await expect(title).toBeVisible();
  await page.getByRole("button", { name: editor.discard, exact: true }).click();
  await expect(page.getByRole("region", { name: "Of today" })).toBeVisible();
  await expect(page.getByText(editor.unsaved, { exact: true })).toBeHidden();

  await page.getByRole("button", { name: editor.undo }).click();
  await expect(title).toBeVisible();
  await expect(page.getByText(editor.unsaved, { exact: true })).toBeVisible();
});
