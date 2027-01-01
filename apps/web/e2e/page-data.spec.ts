/**
 * Working from the data in the editor of a page (ADR 0388): touching one makes a chart or goes into
 * the chosen one, a place can be asked for or dropped on, and a table that needs a value asks for it.
 */
import { plainColumn } from "@mixto/core";
import es from "../messages/es.json" with { type: "json" };
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { chartStrip, dataList, datum, drawnPage, startingCharts } from "./page-editor";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const API = `/api/w/${ESPACIO.direccion}`;
const SOURCE = { nombre: "source_page_data", clave: "made-up-key-of-page-data-01" };
const { strip, editor, starting } = es.pages;

const measure = (name: string, label: string) => ({
  ...plainColumn(name, "decimal"),
  format: "number" as const,
  label,
});
const text = (name: string, label: string) => ({ ...plainColumn(name, "text"), label });

async function publishTable(
  page: Page,
  connectionId: string,
  name: string,
  query: string,
  columns: readonly object[],
  parameters: readonly object[] = [],
) {
  const created = await page.request.post(`${API}/datasets`, { data: { connectionId, name } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const draft = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query,
      definition: { parameters, columns, references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  expect(draft.status(), await draft.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
}

/** Two tables of weather, one of which cannot be read without a zone, and an empty page. */
async function openEmptyPage(page: Page) {
  await completarPrimerArranque(page);
  await crearFuente(SOURCE, {
    readings: `select * from (values ('Cerro', 'Alta', 12.5, 30, 81), ('Puerto', 'Baja', 4, 45, 90),
      ('Valle', 'Baja', 7.5, 10, 66)) as v(station, zone, rain, wind, humidity)`,
    snow: "select * from (values ('Alta', 20), ('Baja', 1)) as v(area, depth)",
  });
  const connection = await conectarFuente(page.request, SOURCE, "Weather");
  await publishTable(
    page,
    connection,
    "Lecturas",
    "select station, zone, rain, wind, humidity from readings",
    [
      text("station", "Estación"),
      text("zone", "Zona"),
      measure("rain", "Lluvia"),
      measure("wind", "Viento"),
      measure("humidity", "Humedad"),
    ],
  );
  await publishTable(
    page,
    connection,
    "Nieve",
    "select area, depth from snow where area = {{lugar}}",
    [text("area", "Sector"), measure("depth", "Espesor")],
    [
      {
        name: "lugar",
        label: null,
        required: true,
        type: "text",
        default: null,
        validation: { minLength: null, maxLength: null },
      },
    ],
  );
  await page.goto(`/w/${ESPACIO.direccion}/pages/new`);
  await page.getByRole("textbox", { name: es.pages.new.name }).fill("Clima");
  await page.getByRole("button", { name: es.pages.new.create }).click();
  await expect(startingCharts(page)).toBeVisible();
}

const chart = (page: Page, name: string) =>
  drawnPage(page).getByRole("region", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const said = (page: Page, sentence: string) =>
  expect(dataList(page).getByRole("status")).toHaveText(sentence);

test("an empty page starts with charts of its data, and one click leaves one in it", async ({
  page,
}) => {
  await openEmptyPage(page);
  const ideas = startingCharts(page);
  await expect(page.getByText(strip.hintStart)).toBeVisible();
  const use = (name: string) =>
    ideas.getByRole("button", { name: starting.use.replace("{name}", name), exact: true });
  // They are drawn with what the table has, and the one that asks for a value is not read.
  const bars = ideas.getByRole("region", { name: "Viento por estación", exact: true });
  await expect(bars).toContainText("Puerto");
  await expect(use("Viento por estación")).toHaveCount(1);
  await expect(ideas.getByText("Espesor")).toHaveCount(0);
  expect(await ideas.getByRole("region").count()).toBeGreaterThan(3);

  // The whole chart is clicked. The others leave, and it is as if one had made it.
  await bars.click({ position: { x: 24, y: 16 } });
  await said(page, strip.taken.replace("{name}", "Viento por estación"));
  await expect(ideas).toHaveCount(0);
  await expect(chart(page, "Viento por estación")).toContainText("Puerto");
  await expect(drawnPage(page).locator("[data-mx-cell]")).toHaveCount(1);
  await expect(
    chartStrip(page, "Viento por estación").getByRole("button", { name: "Valores: Viento" }),
  ).toBeVisible();

  // Taken back, the page is empty again and offers them again; with the keyboard it is the same.
  await button(page, editor.undo).click();
  await expect(ideas).toBeVisible();
  await use("Viento por estación").focus();
  await page.keyboard.press("Enter");
  await expect(chartStrip(page, "Viento por estación")).toBeVisible();
  await button(page, editor.save).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
});

test("touching data makes a chart, fills it and changes it", async ({ page }) => {
  await openEmptyPage(page);

  // The first one says which charts it can start, and the chart names itself.
  await datum(page, "Lluvia").click();
  await button(page, "Barras").click();
  await expect(chart(page, "Lluvia por estación")).toBeInViewport();
  await expect(datum(page, "Estación")).toHaveAttribute("aria-pressed", "true");

  // Another figure joins it.
  await datum(page, "Viento").click();
  await said(page, strip.added.replace("{name}", "Viento").replace("{slot}", "Valores"));
  await expect(chart(page, "Lluvia y viento por estación")).toBeVisible();

  // One that is there opens its place, from where it is changed for another: only what fits is
  // given. A name does, because it can be counted; what is of another table does not.
  await datum(page, "Lluvia").click();
  await button(page, strip.change).click();
  await expect(datum(page, "Espesor")).toBeDisabled();
  await expect(datum(page, "Zona")).toBeEnabled();
  await datum(page, "Humedad").click();
  await said(
    page,
    strip.replaced
      .replace("{name}", "Humedad")
      .replace("{slot}", "Valores")
      .replace("{other}", "Lluvia"),
  );
  await expect(chart(page, "Humedad y viento por estación")).toBeVisible();

  // It becomes another type with what it shows.
  await button(page, strip.type.replace("{name}", "Barras")).click();
  await button(page, "Línea y área").click();
  const now = chartStrip(page, "Humedad y viento por estación");
  await expect(now.getByRole("button", { name: "Valores: Humedad" })).toBeVisible();
  await expect(button(page, strip.type.replace("{name}", "Línea y área"))).toBeVisible();

  // Named by a person, its title is no longer changed by what it shows.
  await button(page, strip.look).click();
  await page.getByRole("textbox", { name: es.pages.panel.title }).fill("El tiempo");
  await chartStrip(page, "El tiempo").getByRole("button", { name: "Valores: Viento" }).click();
  await button(page, strip.remove).click();
  await expect(chart(page, "El tiempo")).toBeVisible();

  await button(page, editor.save).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await button(page, editor.publish).click();
  await page.getByRole("link", { name: editor.open }).click();
  await expect(page).toHaveURL(/\/p\/clima$/);
  await expect(page.getByRole("region", { name: "El tiempo", exact: true })).toBeVisible();
});

test("data is dragged to the page, to a chart and to one of its places", async ({ page }) => {
  await openEmptyPage(page);
  // On one of the charts it starts with: it is not in the page yet, so another one is made. They are
  // waited for: one that says nothing leaves its place, and what is dropped on would not be there.
  await expect(startingCharts(page).getByRole("region").first()).toBeVisible();
  await expect(startingCharts(page).getByText(es.dataStates.loading.title)).toHaveCount(0);
  await datum(page, "Lluvia").dragTo(startingCharts(page));
  await button(page, "Barras").click();
  const bars = chart(page, "Lluvia por estación");
  await expect(bars).toBeVisible();
  await button(page, strip.done).click();

  // Dropped on a chart that was not chosen, it goes to where it would go on touching it.
  await datum(page, "Viento").dragTo(bars);
  const both = "Lluvia y viento por estación";
  await expect(chart(page, both)).toBeVisible();
  // And on a place, to that one.
  await datum(page, "Zona").dragTo(
    chartStrip(page, both).getByRole("button", { name: "Eje: Estación" }),
  );
  await expect(chart(page, "Lluvia y viento por zona")).toBeVisible();
  await button(page, editor.undo).click();
  await expect(chart(page, both)).toBeVisible();
});

test("a table that cannot be read without a value asks for it first", async ({ page }) => {
  await openEmptyPage(page);
  await datum(page, "Espesor").click();
  await button(page, "Barras").click();
  await expect(page.getByText(strip.wait)).toBeVisible();
  const make = button(page, strip.make);
  await expect(make).toBeDisabled();
  await page.getByRole("textbox", { name: "lugar" }).fill("Alta");
  await make.click();
  await expect(chart(page, "Espesor por sector")).toBeVisible();

  // What another table has does not go into it: it starts another chart.
  await datum(page, "Lluvia").click();
  await expect(page.getByText("no tiene dónde mostrar")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(chartStrip(page, "Espesor por sector")).toBeVisible();
});
