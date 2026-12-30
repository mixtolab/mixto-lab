/** On a phone, the settings of a chart come up from below and the chart stays in view (ADR 0329). */
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { crearPagina, prepararDataset } from "./visor";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test.beforeEach(async () => {
  await resetInstallation();
});

test("the chart is seen above its settings while it changes", async ({ page }) => {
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
  const preview = page.getByRole("region", { name: es.pages.editor.previewLabel });
  await preview.locator("canvas").first().tap();
  const panel = page.getByRole("region", {
    name: es.pages.panel.label.replace("{name}", "Línea y área"),
  });
  await expect(panel).toBeInViewport();
  const title = preview.getByRole("heading", { name: "By store" });
  await expect(title).toBeInViewport();
  const [above, below] = await Promise.all([title.boundingBox(), panel.boundingBox()]);
  expect((above?.y ?? 0) + (above?.height ?? 0)).toBeLessThan(below?.y ?? 0);
  await sinDesbordeHorizontal(page, "chart settings");
  await panel.getByRole("button", { name: es.pages.panel.close }).tap();
  await expect(panel).toHaveCount(0);
});
