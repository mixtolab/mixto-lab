/**
 * A table is set column by column on screen (ADR 0399): what each one is called, how it is drawn and
 * with which rules, where it goes, and everything the table used to decide by itself. What is chosen
 * is seen at once, its totals follow its columns, and it stays after saving.
 */
import type { Locator } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const t = es.pages.panel;
const editor = es.pages.editor;

/** Three regions with what each one cost and left, and the total of the first. */
async function openEditor(page: Page, typeVersion = 8) {
  const dataset = await prepararSeries(page);
  const box = { x: 0, y: 0, w: 8, h: 6 };
  const cost = { name: "costo", agg: "sum", field: "costo" };
  const { pageId } = await crearPagina(page, dataset, "places", [
    {
      id: "places",
      type: "table",
      typeVersion,
      title: "By place",
      layout: { phone: { ...box, w: 12 }, tablet: box, desktop: box },
      options: {},
      data: {
        dataset: "ventas",
        params: {},
        shape: {
          groupBy: ["region"],
          measures: [cost, { name: "margen", agg: "sum", field: "margen" }],
          sort: [{ field: "region", direction: "asc" }],
        },
        slots: { columns: ["region", "costo", "margen"] },
        ...(typeVersion === 8
          ? { extra: { totals: { shape: { measures: [cost] }, slots: { values: ["costo"] } } } }
          : {}),
      },
    },
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const table = page
    .getByRole("region", { name: editor.previewLabel })
    .getByRole("region", { name: "By place" });
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "By place") })
    .press("Enter");
  await page.getByRole("button", { name: es.pages.strip.look, exact: true }).click();
  const panel = page.getByRole("region", { name: t.label.replace("{name}", "Tabla") });
  await expect(panel).toBeVisible();
  // Nothing of it is left in the code.
  await expect(panel.getByRole("button", { name: t.seeCode })).toHaveCount(0);
  return { table, panel };
}

const headers = (table: Locator) => table.locator("thead").getByRole("columnheader");
const firstCells = (table: Locator) => table.locator("tbody tr[data-row] > :first-child");
const total = (table: Locator) => table.locator("[data-total]");

/** No control goes out of the panel, and no name of a button is cut or takes two lines. */
async function staysInside(panel: Locator) {
  const edge = await panel.evaluate((element) => element.getBoundingClientRect().right);
  const controls = panel.locator("button, input, select").filter({ visible: true });
  const ends = await controls.evaluateAll((all) =>
    all.map((element) => element.getBoundingClientRect().right),
  );
  expect(ends.length).toBeGreaterThan(10);
  expect(Math.max(...ends)).toBeLessThanOrEqual(edge);
  const cut = await panel
    .locator("fieldset button[aria-pressed]")
    .evaluateAll((all) =>
      all
        .filter((one) => one.scrollWidth > one.clientWidth || one.scrollHeight > one.clientHeight)
        .map((one) => one.textContent),
    );
  expect(cut).toEqual([]);
}

async function openSection(panel: Locator, name: string) {
  const section = panel.getByRole("button", { name, exact: true });
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
}

/** One of the columns in the panel, by what it is called there. */
const column = (panel: Locator, name: RegExp) => panel.getByRole("button", { name });
const choose = (panel: Locator, name: string, label: string) =>
  panel.getByRole("combobox", { name, exact: true }).selectOption({ label });

test("a column is named, drawn, ruled, moved and taken out from the panel, and it stays", async ({
  page,
}) => {
  const { table, panel } = await openEditor(page);
  await expect(headers(table)).toHaveText(["region", "costo", "margen"]);

  await column(panel, /^margen/).click();
  await panel.getByRole("textbox", { name: "Nombre", exact: true }).fill("Lo que queda");
  await expect(headers(table)).toHaveText(["region", "costo", "Lo que queda"]);

  // A rule of this column alone. Only a state has words of its own: the value keeps being written.
  await panel.getByRole("button", { name: "Agregar regla", exact: true }).click();
  await panel.getByRole("textbox", { name: "Valor", exact: true }).fill("100");
  await choose(panel, "Cuándo", "Desde");
  await expect(panel.getByRole("button", { name: "Desde 100", exact: true })).toBeVisible();
  const says = panel.getByRole("textbox", { name: "Qué dice", exact: true });
  await expect(says).toHaveCount(0);
  await choose(panel, "Cómo se dibuja", "Un estado, con color e ícono");
  await says.fill("Sobra");
  const over = table
    .locator("tbody tr[data-row]")
    .getByText(/^Sobra/)
    .first();
  await expect(over).toBeVisible();

  // It goes before the cost with all that is its own.
  await panel.getByRole("button", { name: t.moveUp, exact: true }).last().click();
  await expect(headers(table)).toHaveText(["region", "Lo que queda", "costo"]);
  await expect(over).toBeVisible();

  // It leaves from the data, and the rest keep what is theirs.
  await page.getByRole("button", { name: /: costo$/ }).click();
  await page.getByRole("button", { name: es.pages.strip.remove, exact: true }).click();
  await expect(headers(table)).toHaveText(["region", "Lo que queda"]);

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(headers(table)).toHaveText(["region", "Lo que queda"]);
  await expect(over).toBeVisible();
});

test("a column of names is not offered what only says something of a number", async ({ page }) => {
  const { panel } = await openEditor(page);
  const drawn = panel.getByRole("combobox", { name: "Cómo se dibuja", exact: true });
  await column(panel, /^region/).click();
  const bar = drawn.getByRole("option", { name: "El valor con una barra", exact: true });
  await expect(bar).toHaveCount(0);
  await expect(panel.getByRole("combobox", { name: "Formato", exact: true })).toHaveCount(0);
  await column(panel, /^costo/).click();
  await expect(bar).toHaveCount(1);
  await expect(panel.getByRole("combobox", { name: "Formato", exact: true })).toHaveCount(1);
  // The line of each row needs its dates, which this table does not bring.
  await expect(drawn.getByRole("option", { name: "Un minigráfico", exact: true })).toHaveCount(0);

  // What is drawn with a color offers it, and what compares asks for something to compare with.
  const color = panel.getByText("Color", { exact: true });
  await expect(color).toHaveCount(0);
  await choose(panel, "Cómo se dibuja", "El valor con una barra");
  await expect(color).toHaveCount(1);
  await choose(panel, "Cómo se dibuja", "Cambio contra otra medida");
  await expect(color).toHaveCount(0);
  await expect(panel.getByText(/^Primero agrega un campo en «/)).toBeVisible();
});

test("what a column is compared with is chosen, and every control stays inside the panel", async ({
  page,
}) => {
  const { table, panel } = await openEditor(page);
  await column(panel, /^costo/).click();
  await choose(panel, "Cómo se dibuja", "Cambio contra otra medida");
  await expect(panel.getByText(/^Primero agrega un campo en «/)).toBeVisible();
  await page.getByRole("button", { name: /Medidas de comparación/ }).click();
  await page
    .getByRole("button", { name: /^margen/ })
    .first()
    .click();
  await choose(panel, "Se compara con", "margen");
  await expect(table.locator("tbody tr[data-row]").first()).toContainText("%");
  // Its total is the change of the whole, asked for with it, and not the sum of what it cost.
  const told = total(table).getByRole("cell").nth(1);
  await expect(told).toHaveText(/%/);
  const percent = (text: string | null) =>
    Number((text ?? "").replace(/[^\d,-]/g, "").replace(",", "."));
  const changes = (await table.locator("tbody tr[data-row] > :nth-child(2)").allTextContents()).map(
    percent,
  );
  const whole = percent(await told.textContent());
  expect(whole).toBeGreaterThan(Math.min(...changes));
  expect(whole).toBeLessThan(Math.max(...changes));
  // And it is sorted by what it says.
  await openSection(panel, "Filas");
  await choose(panel, "Parten ordenadas por", "costo");
  await expect
    .poll(async () =>
      (await table.locator("tbody tr[data-row] > :nth-child(2)").allTextContents()).map(percent),
    )
    .toEqual([...changes].sort((a, b) => b - a));

  // Three buttons beside each other take the whole width: in half of it the last one went out.
  await staysInside(panel);
  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();

  // In English their names are longer, and one of them did not fit in a third of the width.
  await page.context().addCookies([{ name: "mixto-locale", value: "en", url: page.url() }]);
  await page.reload();
  await page
    .getByRole("button", { name: en.viewer.configure.replace("{name}", "By place") })
    .press("Enter");
  await page.getByRole("button", { name: en.pages.strip.look, exact: true }).click();
  const look = page.getByRole("region", { name: en.pages.panel.label.replace("{name}", "Table") });
  await column(look, /^costo/).click();
  await expect(look.getByRole("button", { name: "Going down", exact: true })).toBeVisible();
  await staysInside(look);
});

test("the total follows the columns, with the name and the place it is given", async ({ page }) => {
  const { table, panel } = await openEditor(page);
  await expect(total(table)).toHaveCount(1);
  await expect(total(table).getByRole("cell").nth(2)).toHaveText("");

  // Any change of the columns brings the total of all of them.
  await column(panel, /^margen/).click();
  await panel.getByRole("button", { name: t.moveUp, exact: true }).last().click();
  await expect(headers(table)).toHaveText(["region", "margen", "costo"]);
  await expect(total(table).getByRole("cell")).toHaveText([/^Total/, /\d/, /\d/]);
  await panel.getByRole("switch", { name: "Mostrar su total", exact: true }).click();
  await expect(total(table).getByRole("cell").nth(1)).toHaveText("");

  await openSection(panel, "Totales");
  await panel.getByRole("textbox", { name: "Nombre del total", exact: true }).fill("Todas");
  await expect(total(table)).toContainText("Todas");
  await expect(table.locator("tfoot [data-total]")).toHaveCount(1);
  await panel.getByRole("button", { name: "Arriba", exact: true }).click();
  await expect(table.locator("thead [data-total]")).toHaveCount(1);
  const own = panel.getByRole("switch", { name: "Mostrar su total", exact: true });
  await expect(own).toHaveCount(1);
  await panel.getByRole("switch", { name: "Mostrar la fila de totales", exact: true }).click();
  await expect(total(table)).toHaveCount(0);
  // Without the row there is nothing to show or to hide of it.
  await expect(own).toHaveCount(0);
});

test("the rows start in the order that is chosen, until whoever looks asks for another", async ({
  page,
}) => {
  const { table, panel } = await openEditor(page);
  await expect(firstCells(table)).toHaveText(["Centro", "Norte", "Sur"]);
  await openSection(panel, "Filas");
  // It has no groups: nothing to open or to count.
  await expect(panel.getByText("Los grupos parten abiertos", { exact: true })).toHaveCount(0);
  const direction = panel.getByText("En qué sentido", { exact: true });
  await expect(direction).toHaveCount(0);
  await choose(panel, "Parten ordenadas por", "costo");
  await expect(direction).toBeVisible();
  await expect(firstCells(table)).toHaveText(["Centro", "Sur", "Norte"]);
  await table
    .getByRole("button", { name: /region/ })
    .first()
    .click();
  await expect(firstCells(table)).toHaveText(["Centro", "Norte", "Sur"]);
});

test("one made before looks the same, and its total comes when it is turned on", async ({
  page,
}) => {
  const { table, panel } = await openEditor(page, 7);
  await expect(total(table)).toHaveCount(0);
  await openSection(panel, "Apariencia");
  await panel.getByRole("switch", { name: "Una fila sí y otra no con fondo" }).click();
  await expect(table.locator("tbody tr[data-row]").nth(1)).toHaveClass(/bg-muted/);
  await expect(total(table)).toHaveCount(0);
  await openSection(panel, "Totales");
  await panel.getByRole("switch", { name: "Mostrar la fila de totales", exact: true }).click();
  await expect(total(table)).toHaveCount(1);
});
