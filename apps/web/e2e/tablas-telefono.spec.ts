/**
 * Los widgets de tablas en el visor, en teléfono (390 px; tarea 13 de F2, ADR 0191): la tabla va
 * en tarjetas por páginas (D4: ninguna columna se pierde), la lista de ranking a lo ancho, y nada
 * obliga a desplazarse de lado. Con 100.000 filas se ordena y se pasa de página en tarjetas, y la
 * tabla de primera columna fija se desplaza dentro de su zona sin que la ventana de filas se corra.
 */
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararVentas } from "./indicadores";
import { lupaDentroDelCampo } from "./lupa";
import {
  COMPARED_TABLE,
  FILAS_GRANDE,
  fuenteDeTablas,
  medirZona,
  recorrerZona,
  resumen,
  tiempoHasta,
  ventaDe,
  WIDGET_GRANDE_FIJA,
  WIDGETS_TABLAS,
  zona,
} from "./tablas";
import { celda, crearPagina } from "./visor";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

/** La fila de la tabla grande que tiene esa venta: la venta es una permutación de 1 a 100.000. */
const filaConVenta = (venta: number) =>
  Array.from({ length: FILAS_GRANDE }, (_, i) => i + 1).find((n) => ventaDe(n) === venta) ?? 0;
const numero = (n: number) => new Intl.NumberFormat("es").format(n);

test("teléfono (390 px): la tabla va en tarjetas y la lista de ranking a lo ancho, en es y en en, en claro y en oscuro, sin desplazarse de lado", async ({
  page,
  context,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "tablas", WIDGETS_TABLAS.slice(0, 2));
  await fuenteDeTablas(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/tablas`);

  const tabla = celda(page, "Ventas por día");
  const tarjetas = tabla.getByRole("list", { name: "Tabla de datos" });
  await expect(tarjetas.locator("li[data-row]")).toHaveCount(25);
  await expect(tabla.locator("table")).toHaveCount(0);
  await lupaDentroDelCampo(tabla.getByRole("searchbox", { name: "Buscar en la tabla" }));
  // Cada tarjeta trae todas las columnas: el día de título y las demás como nombre y valor.
  const primera = tarjetas.locator("li[data-row]").first();
  await expect(primera.locator("p").first()).toHaveText("1 mar 2026");
  await expect(primera.locator("dt")).toHaveText(["Venta", "Tickets"]);
  await expect(tarjetas.locator("li[data-totals]")).toContainText("76.500");
  await expect(tabla).toContainText("Filas 1 a 25 de 30");
  const ranking = celda(page, "Los mejores días");
  await expect(ranking.getByRole("listitem")).toHaveCount(5);
  await expect(ranking.getByRole("listitem").first()).toContainText("3900");
  // A lo ancho: la lista ocupa el renglón entero, debajo de la tabla.
  const anchos = await Promise.all(
    [tabla, ranking].map((c) => c.evaluate((e) => e.getBoundingClientRect().width)),
  );
  expect(anchos[1]).toBe(anchos[0]);
  await sinDesbordeHorizontal(page, "tablas");

  // En oscuro la tarjeta toma el fondo del tema oscuro: otro color que en claro.
  const fondo = () => primera.evaluate((e) => getComputedStyle(e).backgroundColor);
  await page.emulateMedia({ colorScheme: "light" });
  const claro = await fondo();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(fondo).not.toBe(claro);
  await sinDesbordeHorizontal(page, "tablas en oscuro");

  await context.addCookies([
    { name: cookieName(LOCALE_COOKIE, false), value: "en", url: page.url() },
  ]);
  await page.reload();
  const cards = tabla.getByRole("list", { name: "Data table" });
  await expect(cards.locator("li[data-row]")).toHaveCount(25);
  await expect(tabla).toContainText("Rows 1 to 25 of 30");
  await expect(cards.locator("li[data-row]").first().locator("dt")).toHaveText([
    "Venta",
    "Tickets",
  ]);
  await sinDesbordeHorizontal(page, "tablas en inglés");
});

test("teléfono (390 px): 100.000 filas se ordenan y pasan de página en tarjetas, y la tabla de primera columna fija se desplaza sin correrse", async ({
  page,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "grandes", [...WIDGETS_TABLAS.slice(2), WIDGET_GRANDE_FIJA]);
  await fuenteDeTablas(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/grandes`);

  // En tarjetas: 25 por página, ordenar por venta y pasar a la página siguiente.
  const grande = celda(page, "Cien mil filas");
  const tarjetas = grande.getByRole("list", { name: "Tabla de datos" });
  await expect(tarjetas.locator("li[data-row]")).toHaveCount(25);
  await expect(grande).toContainText(`Filas 1 a 25 de ${numero(FILAS_GRANDE)}`);
  await grande.getByRole("button", { name: /^Ordenar por/ }).click();
  const orden = await tiempoHasta(
    page.getByRole("menuitemradio", { name: "Venta", exact: true }),
    { clic: true },
    { buscar: "li[data-row] p", texto: numero(filaConVenta(1)) },
  );
  expect(orden, "las tarjetas ordenadas llegan").not.toBeNull();
  const pagina = await tiempoHasta(
    grande.getByRole("button", { name: "Siguiente" }),
    { clic: true },
    { buscar: "li[data-row] p", texto: numero(filaConVenta(26)) },
  );
  expect(pagina, "la página siguiente llega").not.toBeNull();
  await expect(grande).toContainText(`Filas 26 a 50 de ${numero(FILAS_GRANDE)}`);
  await sinDesbordeHorizontal(page, "tarjetas de 100.000 filas");

  // Con la primera columna fija: la tabla se desplaza dentro de su zona.
  const fija = zona(page, "Cien mil filas, primera fija");
  await fija.scrollIntoViewIfNeeded();
  await expect(fija.locator("tbody tr[data-row]").first()).toBeVisible();
  const arriba = await medirZona(page, "Cien mil filas, primera fija", 1);
  expect(arriba.altos).toEqual([arriba.tema]);
  expect(arriba.dibujadas).toBeLessThan(100);
  expect(arriba.corrimiento).toBe(0);
  await expect(fija.locator("tbody tr[data-row] td").first()).toHaveCSS("position", "sticky");

  const mitad = FILAS_GRANDE / 2;
  const salto = await tiempoHasta(fija, { desplazar: mitad * arriba.tema }, { fila: mitad + 1 });
  expect(salto, "la fila 50.001 llega justo bajo el encabezado").not.toBeNull();
  const medio = await medirZona(page, "Cien mil filas, primera fija", mitad + 1);
  expect(medio.altos).toEqual([arriba.tema]);
  // La fila queda bajo el encabezado, corrida solo por la media línea del borde del espaciador de
  // arriba: lo mismo que sobra en el hueco, menos de un píxel y una sola vez.
  expect(medio.corrimiento).toBe(medio.sobraArriba);
  expect(medio.sobraArriba).toBeGreaterThanOrEqual(0);
  expect(medio.sobraArriba).toBeLessThan(1);
  expect(medio.dibujadas).toBeLessThan(100);
  const rueda = await recorrerZona(page, "Cien mil filas, primera fija", {
    cuadros: 120,
    paso: 6 * arriba.tema,
    alto: arriba.tema,
  });
  expect(rueda.corridas).toBe(0);
  const ordenFija = await tiempoHasta(
    fija.getByRole("button", { name: "Venta" }),
    { clic: true },
    { buscar: 'tbody tr[aria-rowindex="2"] td:nth-child(2)', texto: "1" },
  );
  expect(ordenFija, "la tabla ordenada llega").not.toBeNull();
  await sinDesbordeHorizontal(page, "tabla fija de 100.000 filas");

  const cuadro = resumen(rueda.duraciones);
  console.log(
    `MEDIDA teléfono: ordenar 100.000 tarjetas=${resumen([orden ?? -1]).mediana}ms; página siguiente=${resumen([pagina ?? -1]).mediana}ms; salto a la fila 50.001=${resumen([salto ?? -1]).mediana}ms; cuadro al desplazar: mediana=${cuadro.mediana}ms, peor=${cuadro.peor}ms; ordenar la tabla fija=${resumen([ordenFija ?? -1]).mediana}ms`,
  );
});

test("phone: a long amount with its bar and its change stays inside its card", async ({ page }) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "comparada", [COMPARED_TABLE]);
  await fuenteDeTablas(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/comparada`);
  const card = celda(page, "Venta comparada").locator("li[data-row]").first();
  await expect(card).toContainText("+15,8 %");
  // What sticks out is measured in every part of the card, not only in the page.
  const sticksOut = await card.evaluate((element) => {
    const edge = element.getBoundingClientRect().right;
    return [...element.querySelectorAll("*")].filter(
      (part) => part.getBoundingClientRect().right > edge,
    ).length;
  });
  expect(sticksOut).toBe(0);
  await sinDesbordeHorizontal(page, "tabla comparada");
});
