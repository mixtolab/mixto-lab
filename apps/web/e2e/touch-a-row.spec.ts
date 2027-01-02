/**
 * Touch a row and the page is filtered by it (ADR 0451), set on the page without writing code; and a cut
 * added to a table that already has figures is read before them (ADR 0452).
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { datum, drawnPage, openTool } from "./page-editor";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const t = es.pages.panel;
const editor = es.pages.editor;
/** What the type of the table calls it. */
const TOUCH = "Al tocar una fila";

const box = (x: number) => ({ x, y: 0, w: 6, h: 6 });
const widget = (
  id: string,
  type: string,
  version: number,
  title: string,
  x: number,
  data: object,
) => ({
  id,
  type,
  typeVersion: version,
  title,
  layout: { phone: { ...box(0), y: x, w: 12 }, tablet: box(x), desktop: box(x) },
  options: {},
  data: { dataset: "ventas", params: {}, ...data },
});
const sum = (field: string) => ({ name: field, agg: "sum", field });

async function open(page: Page, others: readonly object[] = [], variables = {}) {
  const dataset = await prepararSeries(page);
  const widgets = [
    widget("regions", "table", 9, "Regions", 0, {
      shape: { groupBy: ["region"], measures: [sum("costo"), sum("margen")] },
      slots: { columns: ["region", "costo", "margen"] },
    }),
    widget("days", "ranking-list", 1, "Days", 6, {
      shape: { groupBy: ["dia"], measures: [sum("costo")] },
      slots: { label: ["dia"], value: ["costo"] },
    }),
    ...others,
  ];
  const { pageId } = await crearPagina(page, dataset, "touch", widgets, true, variables);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Regions") })
    .press("Enter");
}

test("a tick in the panel makes the touched row filter another widget, and touching it again gives it back", async ({
  page,
}) => {
  await open(page);
  await openTool(page, es.pages.strip.look);
  const panel = page.getByRole("region", { name: t.label.replace("{name}", "Tabla") });
  const touch = panel.getByRole("button", { name: TOUCH, exact: true });
  if ((await touch.getAttribute("aria-expanded")) === "false") await touch.click();
  await panel.getByRole("checkbox", { name: "Days", exact: true }).check();
  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.getByRole("button", { name: editor.publish, exact: true }).click();
  await page.getByRole("link", { name: editor.open }).click();
  await expect(page).toHaveURL(`/w/${ESPACIO.direccion}/p/touch`);

  const region = (name: string) => page.getByRole("region", { name, exact: true });
  const days = region("Days").getByRole("listitem");
  const south = region("Regions").getByRole("button", { name: /^Sur/ });
  // The list shows its first ten days; of the south there are only four.
  await expect(days).toHaveCount(10);
  await south.click();
  await expect(days).toHaveCount(4);
  // The table still has its three rows, and says which one is touched.
  await expect(region("Regions").locator("tr[data-row]")).toHaveCount(3);
  await expect(south).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: test.info().outputPath("touched.png") });
  await south.click();
  await expect(days).toHaveCount(10);
  await expect(south).toHaveAttribute("aria-pressed", "false");
});

/**
 * With a filter of the same on the page, touching a row had its own: two values of the same, one of
 * them out of sight, and choosing another in the filter left the page empty (ADR 0473).
 */
test("touching a row chooses in the filter the page already has", async ({ page }) => {
  const below = { x: 0, y: 20, w: 4, h: 1 };
  const filter = {
    ...widget("filter", "control-select", 1, "Region", 7, {
      shape: { groupBy: ["region"], sort: [{ field: "region", direction: "asc" }] },
      slots: { value: ["region"] },
    }),
    layout: { phone: below, tablet: below, desktop: below },
    interactions: [{ on: "change", action: "set_variable", variable: "where" }],
  };
  await open(page, [filter], { where: { type: "text", label: "Region", default: null } });
  await openTool(page, es.pages.strip.look);
  const panel = page.getByRole("region", { name: t.label.replace("{name}", "Tabla") });
  const touch = panel.getByRole("button", { name: TOUCH, exact: true });
  if ((await touch.getAttribute("aria-expanded")) === "false") await touch.click();
  // It filters nothing yet: the filter was written by hand, and the list is connected from here.
  await panel.getByRole("checkbox", { name: "Days", exact: true }).check();
  await panel
    .getByRole("switch", { name: t.touchRow.moves.replace("{filter}", "Region"), exact: true })
    .check();
  await page.screenshot({ path: test.info().outputPath("panel.png") });
  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.getByRole("button", { name: editor.publish, exact: true }).click();
  await page.getByRole("link", { name: editor.open }).click();
  await expect(page).toHaveURL(`/w/${ESPACIO.direccion}/p/touch`);

  const region = (name: string) => page.getByRole("region", { name, exact: true });
  const days = region("Days").getByRole("listitem");
  const rows = region("Regions").locator("tr[data-row]");
  const chosen = page.getByRole("button", { name: /^Region: / });
  const south = region("Regions").getByRole("button", { name: /^Sur/ });
  await expect(days).toHaveCount(10);
  await south.click();
  await expect(days).toHaveCount(4);
  await expect(chosen).toHaveAccessibleName("Region: Sur");
  await expect(rows).toHaveCount(3);
  await page.screenshot({ path: test.info().outputPath("moved.png") });
  // Touching another changes that same one, and the page is not left empty.
  await region("Regions")
    .getByRole("button", { name: /^Norte/ })
    .click();
  await expect(south).toHaveAttribute("aria-pressed", "false");
  await expect(chosen).toHaveAccessibleName("Region: Norte");
  await expect(days).not.toHaveCount(0);
});

test("a cut added to a table with figures is read before them, also if the table is narrow", async ({
  page,
}) => {
  await open(page);
  await datum(page, "dia").click();
  const table = drawnPage(page).getByRole("region", { name: "Regions", exact: true });
  const headings = table.getByRole("columnheader");
  // Where the figures do not fit whole is where the table used to change the order it was given.
  expect((await table.boundingBox())?.width).toBeLessThan(620);
  await expect(headings.nth(0)).toContainText("region");
  await expect(headings.nth(1)).toContainText("dia");
  await expect(headings.nth(2)).toContainText("costo");
});
