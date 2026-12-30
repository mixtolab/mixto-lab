/**
 * Configuring a chart on screen (ADR 0329): it is clicked on the page, each change is seen without
 * saving, it can be undone, and only what is saved is what the published page shows.
 */
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { crearPagina, prepararDataset, rutaDe } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const t = es.pages.panel;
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
    line("today", "Of today", 0, 5),
    line("earlier", "Of an earlier version", 3, 3),
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  await expect(page.getByRole("region", { name: editor.previewLabel })).toBeVisible();
}

const chart = (page: Page, name: string) =>
  page.getByRole("region", { name: editor.previewLabel }).getByRole("region", { name });
const settings = (page: Page) =>
  page.getByRole("region", { name: t.label.replace("{name}", "Línea y área") });

test("a chart is clicked, changes at once, is undone and is saved when asked", async ({ page }) => {
  await openEditor(page);
  const today = chart(page, "Of today");
  await today.locator("canvas").first().click();
  await expect(settings(page)).toBeVisible();
  // The settings take the place of the gallery, which is still there on closing them.
  const gallery = page.getByRole("region", { name: es.pages.side.label });
  await expect(gallery).toBeHidden();

  // A second line, with its name and its color: the legend of the chart says both.
  await settings(page).getByRole("button", { name: "Agregar línea", exact: true }).click();
  await settings(page).getByRole("textbox", { name: "Nombre en el gráfico" }).fill("Average");
  await expect(today.getByRole("listitem").filter({ hasText: "Average" })).toBeVisible();
  await settings(page).getByRole("button", { name: "Color 5 del tema" }).click();
  await expect(
    today.getByRole("listitem").filter({ hasText: "Average" }).locator(".bg-chart-5"),
  ).toHaveCount(1);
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
  await expect(today.getByRole("listitem").filter({ hasText: "Average" })).toBeVisible();

  // Closing gives the gallery back and leaves the keyboard where it was.
  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);
  await expect(gallery).toBeVisible();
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
  const panel = settings(page);
  await expect(panel).toBeVisible();
  // It keeps what it had: that version was filled without saying so.
  await expect(panel.getByRole("button", { name: "Suave" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await panel.getByRole("textbox", { name: t.title }).fill("With another title");
  await expect(chart(page, "With another title")).toBeVisible();
});

test("changes recovered on coming back can be discarded, and that is undone too", async ({
  page,
}) => {
  await openEditor(page);
  const title = page.getByRole("region", { name: "By the week" });
  await page.getByRole("region", { name: "Of today" }).locator("canvas").first().click();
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
