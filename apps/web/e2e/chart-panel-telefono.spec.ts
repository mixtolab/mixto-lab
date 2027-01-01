/**
 * On a phone, the data and the settings of a chart come up from below, and the chart stays in view
 * (ADR 0329, 0388).
 */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { chartLook, dataList, datum, drawnPage } from "./page-editor";
import { crearPagina, prepararDataset } from "./visor";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test.beforeEach(async () => {
  await resetInstallation();
});

test("the chart is seen above its data and its settings while it changes", async ({ page }) => {
  const dataset = await prepararDataset(page);
  const box = { x: 0, y: 0, w: 12, h: 3 };
  const { pageId } = await crearPagina(page, dataset, "charts", [
    {
      id: "line",
      type: "line-chart",
      typeVersion: 6,
      title: "By store",
      layout: { phone: box, tablet: box, desktop: box },
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          groupBy: ["tienda"],
          measures: [{ name: "venta", agg: "sum", field: "venta" }],
        },
        slots: { axis: ["tienda"], values: ["venta"] },
      },
    },
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const preview = drawnPage(page);
  await preview.locator("canvas").first().tap();
  const title = preview.getByRole("heading", { name: "By store" });
  const isOver = async (sheet: Locator) => {
    await expect(sheet).toBeInViewport();
    await expect(title).toBeInViewport();
    const [above, below] = await Promise.all([title.boundingBox(), sheet.boundingBox()]);
    expect((above?.y ?? 0) + (above?.height ?? 0)).toBeLessThan(below?.y ?? 0);
  };

  // The data: what the chart shows is marked, and touching another takes its place.
  await page.getByRole("button", { name: es.pages.data.label, exact: true }).tap();
  const list = dataList(page);
  await isOver(list);
  await expect(datum(page, "tienda")).toHaveAttribute("aria-pressed", "true");
  await sinDesbordeHorizontal(page, "data of the chart");
  await list.getByRole("button", { name: es.pages.data.close, exact: true }).tap();
  await expect(list).toBeHidden();

  await page.getByRole("button", { name: es.pages.strip.look, exact: true }).tap();
  const panel = chartLook(page, "Línea y área");
  await isOver(panel);
  await sinDesbordeHorizontal(page, "chart settings");
  await panel.getByRole("button", { name: es.pages.panel.close }).tap();
  await expect(panel).toHaveCount(0);
});
