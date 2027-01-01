/**
 * A ranking is changed on screen (ADR 0366): which names go first, where their bar goes, the icon and
 * the color of one of them and what is said over the list. What is chosen is seen at once, and one
 * made before keeps its lines until somebody asks for the new ones.
 */
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { openTool } from "./page-editor";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const t = es.pages.panel;
const editor = es.pages.editor;
const w = es.widgets.rankingList;

/** Three regions that come in the order of the alphabet, and twelve days if asked. */
async function openEditor(page: Page, typeVersion: number, label = "region") {
  const dataset = await prepararSeries(page);
  const box = { x: 0, y: 0, w: 8, h: 6 };
  const { pageId } = await crearPagina(page, dataset, "places", [
    {
      id: "places",
      type: "ranking-list",
      typeVersion,
      title: "By place",
      layout: { phone: { ...box, w: 12 }, tablet: box, desktop: box },
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          groupBy: [label],
          measures: [{ name: "costo", agg: "sum", field: "costo" }],
          sort: [{ field: label, direction: "asc" }],
        },
        slots: { label: [label], value: ["costo"] },
      },
    },
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const list = page
    .getByRole("region", { name: editor.previewLabel })
    .getByRole("region", { name: "By place" });
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "By place") })
    .press("Enter");
  await openTool(page, es.pages.strip.look);
  const panel = page.getByRole("region", {
    name: t.label.replace("{name}", "Lista de ranking"),
  });
  await expect(panel).toBeVisible();
  // Nothing of it is left in the code.
  await expect(panel.getByRole("button", { name: t.seeCode })).toHaveCount(0);
  return { list, panel };
}

async function openSection(panel: Locator, name: string) {
  const section = panel.getByRole("button", { name, exact: true });
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
}

const names = (list: Locator) => list.locator("tbody").getByRole("rowheader");

test("the order, the bar and the icon of a name are chosen on the page, and stay", async ({
  page,
}) => {
  const { list, panel } = await openEditor(page, 4);
  const choose = (name: string, label: string) =>
    panel.getByRole("combobox", { name, exact: true }).selectOption({ label });

  // They came by the alphabet, and they are in order of what they are worth.
  await expect(names(list)).toHaveText(["Centro", "Sur", "Norte"]);
  await expect(list.getByText(w.halfBy, { exact: true })).toBeVisible();

  await openSection(panel, "Forma");
  await choose("Primero van", "Los más bajos");
  await expect(names(list)).toHaveText(["Norte", "Sur", "Centro"]);
  await expect(list.locator("[data-share]")).toHaveCount(3);
  await choose("Barra", "Sin barra");
  await expect(list.locator("[data-share]")).toHaveCount(0);

  // A name takes its icon and its color without writing code.
  await openSection(panel, "Ícono y color de un nombre");
  await panel.getByRole("button", { name: "Agregar un nombre", exact: true }).click();
  await panel.getByRole("textbox", { name: "Nombre, como viene" }).fill("Sur");
  const icon = panel.getByRole("combobox", { name: "Ícono", exact: true });
  await expect(icon.locator("option").first()).toHaveText("Sin ícono");
  await icon.selectOption({ label: "Sol" });
  await panel.getByRole("button", { name: "Color 5 de la paleta" }).click();
  await expect(names(list).filter({ hasText: "Sur" }).locator("svg")).toHaveCount(1);

  await openSection(panel, "Arriba de la lista");
  await panel.getByRole("switch", { name: "Decir lo principal" }).click();
  await expect(list.getByText(w.halfBy, { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(names(list)).toHaveText(["Norte", "Sur", "Centro"]);
  await expect(names(list).filter({ hasText: "Sur" }).locator("svg")).toHaveCount(1);
  await expect(list.locator("[data-share]")).toHaveCount(0);
});

test("whoever looks sees those left out, and pointing at a line says the rest of it", async ({
  page,
}) => {
  const { list } = await openEditor(page, 4, "dia");
  await expect(names(list)).toHaveCount(10);
  await list.getByRole("button", { name: w.seeAll, exact: true }).click();
  await expect(names(list)).toHaveCount(12);
  await list.getByRole("button", { name: w.seeFewer, exact: true }).click();
  await expect(names(list)).toHaveCount(10);

  await names(list).nth(1).hover();
  const card = list.locator("[data-ranking-card]");
  await expect(card).toBeVisible();
  await expect(card).toContainText(w.upTo.replace("{place}", "2"));
  // All of it is inside its list, also on the line that is nearest to its edge.
  const [said, around] = [await card.boundingBox(), await list.boundingBox()];
  expect(said?.x ?? 0).toBeGreaterThanOrEqual(around?.x ?? 0);
  expect((said?.x ?? 0) + (said?.width ?? 0)).toBeLessThanOrEqual(
    (around?.x ?? 0) + (around?.width ?? 0),
  );
});

test("one made before keeps its lines and the order of its data, and takes the new ones if asked", async ({
  page,
}) => {
  const { list, panel } = await openEditor(page, 3);
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list.getByRole("listitem").first()).toContainText("Centro");
  await expect(list.getByRole("listitem").last()).toContainText("Sur");
  await expect(list.getByRole("table")).toHaveCount(0);
  await openSection(panel, "Forma");
  await panel
    .getByRole("combobox", { name: "Cada nombre", exact: true })
    .selectOption({ label: "En una línea, con columnas" });
  await expect(names(list)).toHaveCount(3);
});
