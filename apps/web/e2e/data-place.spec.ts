import es from "../messages/es.json" with { type: "json" };
import { block, DATA, openData, search, source, state, tableIn } from "./data-place";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente } from "./fuente";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";
import {
  armarModelo,
  MODELO,
  mapa,
  publicarLocales,
  publicarTabla,
  publicarVentas,
} from "./modelos";

/**
 * The one place for data (ADR 0389), against a real source: what there is, where it comes from and
 * what is wrong with it, with the figures of each model.
 */
const SOURCE = { nombre: "recorrido_datos", clave: "clave-inventada-de-datos-4419" };
/** The name `publicarVentas` gives to its connection. */
const SALES = "Ventas inventadas";
const texts = es.data;

test.afterAll(async () => {
  await borrarFuente(SOURCE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

/** A model with its measure over a table, and another table that no model has. */
async function prepare(page: Page): Promise<void> {
  await completarPrimerArranque(page);
  const connection = await publicarVentas(page, SOURCE);
  await publicarLocales(page, connection);
  await armarModelo(page);
}

const narrow = async (page: Page): Promise<void> => {
  const { wide, seen } = await page.evaluate(() => ({
    wide: document.documentElement.scrollWidth,
    seen: window.innerWidth,
  }));
  expect(wide).toBeLessThanOrEqual(seen);
};

test("the data is in one place: figures, tables and columns, searched and narrowed by source", async ({
  page,
  browser,
}) => {
  await prepare(page);
  await conectarFuente(page.request, SOURCE, "Archivo sin tablas");

  // Each model with its figures and its tables; what is in none is apart.
  await openData(page);
  const model = block(page, MODELO);
  await expect(model.getByRole("link", { name: /Venta.*450/ })).toBeVisible();
  await expect(tableIn(model, "Ventas")).toContainText("2 filas");
  await expect(tableIn(block(page), "Locales")).toBeVisible();
  await expect(state(page)).toContainText("2 tablas de 2 fuentes, sin problemas.");

  // A column is found by its name, in the table that has it, and it opens there.
  await search(page).fill("zona");
  await expect(model).toHaveCount(0);
  await tableIn(block(page), "Locales").getByRole("link", { name: "zona", exact: true }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+\?column=zona$/);
  await expect(page.getByRole("region", { name: "Lo que se puede cambiar de zona" })).toBeVisible();

  // Going back keeps what was searched; the menu leads to all of it.
  await page.goBack();
  await expect(search(page)).toHaveValue("zona");
  await openData(page);
  await expect(search(page)).toHaveValue("");
  await expect(model).toBeVisible();

  // One source leaves only what comes from it, and from there another table is brought.
  await source(page, "Archivo sin tablas").click();
  await expect(page.getByText(texts.nothingFrom)).toBeVisible();
  await expect(model).toHaveCount(0);
  await source(page, SALES).click();
  await expect(model).toBeVisible();
  await expect(page).toHaveURL(/\?source=[0-9a-f-]+$/);
  await page.reload();
  await expect(source(page, SALES)).toHaveAttribute("aria-pressed", "true");
  await state(page).getByRole("link", { name: texts.bringFrom }).click();
  await page.waitForURL(/\/data\/bring\?connection=[0-9a-f-]+$/);
  const from = page.getByRole("region", { name: es.bring.from, exact: true });
  await expect(from.getByRole("button", { name: SALES })).toHaveAttribute("aria-expanded", "true");

  // A figure opens its measure, and a model its map.
  await openData(page);
  await model.getByRole("link", { name: /Venta.*450/ }).click();
  await page.waitForURL(/\/models\/[0-9a-f-]+\?measure=/);
  await expect(mapa(page)).toBeVisible();

  // The addresses of the lists that were before lead here, with what they asked for.
  await page.goto(`/w/${ESPACIO.direccion}/connections`);
  await expect(page).toHaveURL(new RegExp(`${DATA}$`));
  await page.goto(`/w/${ESPACIO.direccion}/models`);
  await expect(page).toHaveURL(new RegExp(`${DATA}$`));
  await page.goto(`/w/${ESPACIO.direccion}/datasets?search=zona`);
  await expect(search(page)).toHaveValue("zona");

  // Whoever only reads pages does not have it.
  const link = await invitar(page, INVITADO.correo, "Lector");
  const other = await browser.newContext({ locale: "es-ES" });
  const reader = await other.newPage();
  await aceptarInvitacion(reader, link, INVITADO);
  await expect(reader.getByRole("link", { name: es.nav.data, exact: true })).toHaveCount(0);
  await reader.goto(DATA);
  await expect(
    reader.getByRole("heading", { name: "No tienes permiso para ver esto" }),
  ).toBeVisible();
  await other.close();
});

test("what is wrong is said first, and only that can be left", async ({ page }) => {
  await prepare(page);
  // A source that does not let in, and a table that brings what its source does not have.
  const broken = await conectarFuente(
    page.request,
    { nombre: SOURCE.nombre, clave: "otra-clave-que-no-es" },
    "Archivo cerrado",
  );
  await page.request.post(`/api/w/${ESPACIO.direccion}/connections/${broken}/test`);
  await publicarTabla(page, broken, "Expedientes", "expedientes", { id: "integer" });

  await openData(page);
  await expect(source(page, "Archivo cerrado")).toContainText(texts.down);
  await expect(state(page)).toContainText("Archivo cerrado no respondió la última vez");
  await state(page).getByRole("button", { name: texts.look, exact: true }).click();
  await expect(tableIn(block(page), "Expedientes")).toBeVisible();
  await expect(tableIn(block(page), "Locales")).toHaveCount(0);
  await expect(state(page)).toContainText("no respondió");
  await expect(
    state(page).getByRole("link", { name: texts.settings, exact: true }),
  ).toHaveAttribute("href", new RegExp(`/connections/${broken}$`));

  // With the keyboard, another source is chosen, and all of them again.
  await source(page, SALES).focus();
  await page.keyboard.press("Enter");
  await expect(block(page, MODELO)).toBeVisible();
  await expect(tableIn(block(page), "Expedientes")).toHaveCount(0);
  await source(page, texts.allSources).focus();
  await page.keyboard.press("Space");
  await expect(tableIn(block(page), "Expedientes")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the place for data fits, with its sources, its figures and what is searched", async ({
    page,
  }) => {
    await prepare(page);
    await page.goto(DATA);
    const model = block(page, MODELO);
    await expect(model.getByRole("link", { name: /Venta.*450/ })).toBeVisible();
    await expect(tableIn(model, "Ventas")).toContainText("2 filas");
    await narrow(page);

    await search(page).fill("zona");
    await expect(
      tableIn(block(page), "Locales").getByRole("link", { name: "zona", exact: true }),
    ).toBeVisible();
    await narrow(page);

    await search(page).fill("");
    await source(page, SALES).click();
    await expect(state(page).getByRole("link", { name: texts.settings })).toBeVisible();
    await narrow(page);
  });
});
