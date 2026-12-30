/**
 * The table widgets in the viewer, on desktop (task 13 of F2, ADR 0191): the table and the ranking
 * list are drawn with their numbers, and the 100,000-row table draws only what is seen, with each
 * row of the exact theme height: without that the row window drifts.
 */
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararVentas } from "./indicadores";
import { lupaDentroDelCampo } from "./lupa";
import {
  FILAS_GRANDE,
  fuenteDeTablas,
  medirZona,
  recorrerZona,
  resumen,
  tiempoHasta,
  ventaDe,
  WIDGETS_TABLAS,
  zona,
} from "./tablas";
import { celda, crearPagina } from "./visor";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("la tabla y la lista de ranking se dibujan con sus números y sus totales", async ({
  page,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "tablas", WIDGETS_TABLAS);
  await fuenteDeTablas(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/tablas`);

  const tabla = celda(page, "Ventas por día");
  await expect(tabla.getByRole("columnheader")).toHaveText(["Día", "Venta", "Tickets"]);
  await expect(tabla.locator("tbody tr[data-row]").first()).toContainText("1 mar 2026");
  await expect(tabla.locator("tfoot")).toContainText("76.500");

  const ranking = celda(page, "Los mejores días");
  await expect(ranking.getByRole("listitem")).toHaveCount(5);
  // The largest of the thirty made-up days: 1000 + 29 × 100.
  await expect(ranking.getByRole("listitem").first()).toContainText("3900");
});

test("100.000 filas: cada fila mide el alto de fila del tema y la ventana no se corre al desplazar ni al ordenar", async ({
  page,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "tablas", WIDGETS_TABLAS);
  await fuenteDeTablas(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/tablas`);
  const grande = zona(page, "Cien mil filas");
  await grande.scrollIntoViewIfNeeded();
  await expect(grande.locator("tbody tr[data-row]").first()).toBeVisible();

  // At the top: only the visible is drawn, and each row measures exactly the theme height.
  const arriba = await medirZona(page, "Cien mil filas", 1);
  expect(arriba.altos).toEqual([arriba.tema]);
  expect(arriba.dibujadas).toBeLessThan(100);
  expect(arriba.corrimiento).toBe(0);
  // The gap of what is not drawn measures its rows times the theme height. It has left over, once
  // only and not per row, half of the line that separates it from the last drawn row (collapsed
  // borders): less than a pixel, which does not grow with the rows.
  expect(arriba.huecos.map((hueco) => hueco.filas)).toEqual([FILAS_GRANDE - arriba.dibujadas]);
  const sobra = (arriba.huecos[0]?.alto ?? -1) - (FILAS_GRANDE - arriba.dibujadas) * arriba.tema;
  expect(sobra).toBeGreaterThanOrEqual(0);
  expect(sobra).toBeLessThan(1);
  console.log(
    `MEDIDA alto de fila del tema=${arriba.tema}px; filas dibujadas=${arriba.dibujadas}; sobra del hueco=${sobra}px; alto total=${arriba.total}px`,
  );

  // Halfway: the row that is due is left right under the header.
  const mitad = FILAS_GRANDE / 2;
  const salto = await tiempoHasta(grande, { desplazar: mitad * arriba.tema }, { fila: mitad + 1 });
  expect(salto, "la fila 50.001 llega justo bajo el encabezado").not.toBeNull();
  const medio = await medirZona(page, "Cien mil filas", mitad + 1);
  expect(medio.altos).toEqual([arriba.tema]);
  // The row is left under the header, shifted only by the half line of the upper spacer's border:
  // the same that is left over in the gap, less than a pixel and only once.
  expect(medio.corrimiento).toBe(medio.sobraArriba);
  expect(medio.sobraArriba).toBeGreaterThanOrEqual(0);
  expect(medio.sobraArriba).toBeLessThan(1);
  expect(medio.dibujadas).toBeLessThan(100);

  // Like a wheel that does not stop: six rows per frame for two seconds. In each frame the row that
  // is due is in its place.
  const rueda = await recorrerZona(page, "Cien mil filas", {
    cuadros: 120,
    paso: 6 * arriba.tema,
    alto: arriba.tema,
  });
  expect(rueda.corridas).toBe(0);

  // At the end: the last row exists and is number 100,000.
  await grande.evaluate((e) => e.scrollTo(0, e.scrollHeight));
  const ultima = grande.locator(`tbody tr[aria-rowindex="${FILAS_GRANDE + 1}"]`);
  await expect(ultima).toBeVisible();
  await expect(ultima.locator("td").first()).toHaveText("100.000");
  const fin = await medirZona(page, "Cien mil filas", FILAS_GRANDE);
  expect(fin.altos).toEqual([arriba.tema]);

  // Sort by sales: the zone goes back to the top and the first row is the one with the lowest sale.
  const orden = await tiempoHasta(
    grande.getByRole("button", { name: "Venta" }),
    { clic: true },
    { buscar: 'tbody tr[aria-rowindex="2"] td:nth-child(2)', texto: "1" },
  );
  expect(orden, "la tabla ordenada llega").not.toBeNull();
  const primera = grande.locator('tbody tr[aria-rowindex="2"]');
  await expect(primera.locator("td").nth(1)).toHaveText("1");
  const menor = Array.from({ length: FILAS_GRANDE }, (_, i) => i + 1).find((n) => ventaDe(n) === 1);
  await expect(primera.locator("td").first()).toHaveText(
    new Intl.NumberFormat("es").format(menor ?? 0),
  );
  const ordenada = await medirZona(page, "Cien mil filas", 1);
  expect(ordenada.altos).toEqual([arriba.tema]);
  expect(ordenada.corrimiento).toBe(0);
  const cuadro = resumen(rueda.duraciones);
  console.log(
    `MEDIDA escritorio: salto a la fila 50.001=${resumen([salto ?? -1]).mediana}ms; cuadro al desplazar: mediana=${cuadro.mediana}ms, peor=${cuadro.peor}ms; ordenar 100.000 filas=${resumen([orden ?? -1]).mediana}ms`,
  );
});

test("el menú de columnas esconde y muestra columnas, se recorre con el teclado y devuelve el foco", async ({
  page,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "tablas", WIDGETS_TABLAS);
  await fuenteDeTablas(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/tablas`);
  const tabla = celda(page, "Ventas por día");
  const boton = tabla.getByRole("button", { name: "Columnas" });
  const menu = page.getByRole("menu");
  const casilla = (nombre: string) => menu.getByRole("menuitemcheckbox", { name: nombre });

  // Marking does not close the menu: two columns are hidden in a row.
  await boton.click();
  await expect(casilla("Venta")).toHaveAttribute("aria-checked", "true");
  await casilla("Venta").click();
  await casilla("Tickets").click();
  await expect(menu).toBeVisible();
  await expect(tabla.getByRole("columnheader")).toHaveText(["Día"]);
  // The last column in view cannot be hidden: the table is not left empty.
  await expect(casilla("Día")).toHaveAttribute("aria-disabled", "true");

  // Escape closes it and the focus goes back to the button.
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(boton).toBeFocused();

  // With the keyboard: it opens on the first checkbox that can be changed (Día cannot), one goes
  // down with the arrows and marks with Space.
  await page.keyboard.press("Enter");
  await expect(casilla("Venta")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(casilla("Tickets")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  // The menu moves the focus of the arrow on the next turn: it is waited for before marking, or
  // Space lands on the earlier checkbox.
  await expect(casilla("Venta")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(tabla.getByRole("columnheader")).toHaveText(["Día", "Venta"]);
  await expect(casilla("Día")).not.toHaveAttribute("aria-disabled", "true");

  // A click outside closes it.
  await page.mouse.click(5, 5);
  await expect(menu).toHaveCount(0);
});

test("quien mira busca, filtra por columna y elige filas, y la zona muestra filas enteras", async ({
  page,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "tablas", WIDGETS_TABLAS);
  await fuenteDeTablas(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/tablas`);
  const tabla = celda(page, "Ventas por día");
  const filas = tabla.locator("tbody tr[data-row]");
  const buscador = tabla.getByRole("searchbox", { name: "Buscar en la tabla" });
  await expect(filas.first()).toBeVisible();
  await lupaDentroDelCampo(buscador);

  // With nothing filtered: the zone is a whole number of rows and none is cut.
  const sobra = await tabla.locator("section[data-virtual]").evaluate((zona) => {
    const fila = zona.querySelector("tbody tr[data-row]")?.getBoundingClientRect().height ?? 0;
    const resto = zona.clientHeight % fila;
    return Math.min(resto, fila - resto);
  });
  expect(sobra).toBeLessThanOrEqual(1);

  // Searching leaves the rows that match, with the total of what is filtered and that of all.
  const general = (await tabla.locator('tfoot tr[data-total="all"] td').nth(1).textContent()) ?? "";
  await buscador.fill("3900");
  await expect(filas).toHaveCount(1);
  const filtrado = tabla.locator('tfoot tr[data-total="filtered"]');
  await expect(filtrado).toContainText("Total filtrado");
  // With a single row, the filtered total says the same as it.
  await expect(filtrado.locator("td").nth(1)).toHaveText(
    (await filas.first().locator("td").nth(1).textContent()) ?? "",
  );
  await expect(tabla.locator('tfoot tr[data-total="all"]')).toContainText("Total sin filtrar");
  await expect(tabla.locator('tfoot tr[data-total="all"] td').nth(1)).toHaveText(general);
  await buscador.fill("nada que exista");
  await expect(tabla.getByText("Ninguna fila coincide con lo que se busca.")).toBeVisible();
  await tabla.getByRole("button", { name: "Quitar filtros" }).click();
  // The button goes: the focus stays on the search box and not at the start of the document.
  await expect(buscador).toBeFocused();
  await expect(buscador).toHaveValue("");

  // Filtering by a range and choosing what was filtered: each filter is a tab that opens on
  // touching it.
  await tabla.getByRole("button", { name: "Filtros", exact: true }).click();
  const fichas = tabla.getByRole("group", { name: "Filtros" });
  await fichas.getByRole("button", { name: "Venta", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Venta desde" }).fill("3800");
  await expect(filas).toHaveCount(2);
  // Escape closes the box and the focus goes back to the tab, which says what was chosen.
  await page.keyboard.press("Escape");
  await expect(fichas.getByRole("button", { name: "Venta: desde 3800" })).toBeFocused();
  await expect(tabla.getByRole("button", { name: "Filtros (1)" })).toBeVisible();
  await tabla.getByRole("checkbox", { name: "Elegir todas las filas" }).check();
  await expect(tabla.getByRole("status").filter({ hasText: "elegidas" })).toHaveText(
    "2 filas elegidas",
  );

  // The selection continues on removing the filter, and one can see only the chosen ones.
  await tabla.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(filas.nth(2)).toBeVisible();
  await tabla.getByRole("button", { name: "Ver solo las elegidas" }).click();
  await expect(filas).toHaveCount(2);
  await tabla.getByRole("button", { name: "Quitar selección" }).click();
  await expect(filas.nth(2)).toBeVisible();
  await expect(buscador).toBeFocused();

  // Unchecking the last chosen one also removes the «only the chosen ones»: the next does not
  // filter on its own.
  const primera = filas.first().getByRole("checkbox");
  await primera.check();
  await tabla.getByRole("button", { name: "Ver solo las elegidas" }).click();
  await expect(filas).toHaveCount(1);
  await primera.uncheck();
  await expect(filas.nth(2)).toBeVisible();
  await primera.check();
  await expect(filas.nth(2)).toBeVisible();
});
