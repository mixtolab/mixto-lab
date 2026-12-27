/**
 * Los widgets de tablas en el visor, en escritorio (tarea 13 de F2, ADR 0191): la tabla y la lista
 * de ranking se dibujan con sus números, y la tabla de 100.000 filas dibuja solo lo que se ve, con
 * cada fila del alto exacto del tema: sin eso la ventana de filas se corre.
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
  // El mayor de los treinta días inventados: 1000 + 29 × 100.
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

  // Arriba: solo se dibuja lo visible, y cada fila mide exactamente el alto del tema.
  const arriba = await medirZona(page, "Cien mil filas", 1);
  expect(arriba.altos).toEqual([arriba.tema]);
  expect(arriba.dibujadas).toBeLessThan(100);
  expect(arriba.corrimiento).toBe(0);
  // El hueco de lo que no se dibuja mide sus filas por el alto del tema. Le sobra, una sola vez y
  // no por fila, la mitad de la línea que lo separa de la última fila dibujada (bordes unidos):
  // menos de un píxel, que no crece con las filas.
  expect(arriba.huecos.map((hueco) => hueco.filas)).toEqual([FILAS_GRANDE - arriba.dibujadas]);
  const sobra = (arriba.huecos[0]?.alto ?? -1) - (FILAS_GRANDE - arriba.dibujadas) * arriba.tema;
  expect(sobra).toBeGreaterThanOrEqual(0);
  expect(sobra).toBeLessThan(1);
  console.log(
    `MEDIDA alto de fila del tema=${arriba.tema}px; filas dibujadas=${arriba.dibujadas}; sobra del hueco=${sobra}px; alto total=${arriba.total}px`,
  );

  // A la mitad: la fila que toca queda justo bajo el encabezado.
  const mitad = FILAS_GRANDE / 2;
  const salto = await tiempoHasta(grande, { desplazar: mitad * arriba.tema }, { fila: mitad + 1 });
  expect(salto, "la fila 50.001 llega justo bajo el encabezado").not.toBeNull();
  const medio = await medirZona(page, "Cien mil filas", mitad + 1);
  expect(medio.altos).toEqual([arriba.tema]);
  // La fila queda bajo el encabezado, corrida solo por la media línea del borde del espaciador de
  // arriba: lo mismo que sobra en el hueco, menos de un píxel y una sola vez.
  expect(medio.corrimiento).toBe(medio.sobraArriba);
  expect(medio.sobraArriba).toBeGreaterThanOrEqual(0);
  expect(medio.sobraArriba).toBeLessThan(1);
  expect(medio.dibujadas).toBeLessThan(100);

  // Como una rueda que no para: seis filas por cuadro durante dos segundos. En cada cuadro la fila
  // que toca está en su lugar.
  const rueda = await recorrerZona(page, "Cien mil filas", {
    cuadros: 120,
    paso: 6 * arriba.tema,
    alto: arriba.tema,
  });
  expect(rueda.corridas).toBe(0);

  // Al final: la última fila existe y es la 100.000.
  await grande.evaluate((e) => e.scrollTo(0, e.scrollHeight));
  const ultima = grande.locator(`tbody tr[aria-rowindex="${FILAS_GRANDE + 1}"]`);
  await expect(ultima).toBeVisible();
  await expect(ultima.locator("td").first()).toHaveText("100.000");
  const fin = await medirZona(page, "Cien mil filas", FILAS_GRANDE);
  expect(fin.altos).toEqual([arriba.tema]);

  // Ordenar por venta: la zona vuelve arriba y la primera fila es la de menor venta.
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

  // Marcar no cierra el menú: se esconden dos columnas seguidas.
  await boton.click();
  await expect(casilla("Venta")).toHaveAttribute("aria-checked", "true");
  await casilla("Venta").click();
  await casilla("Tickets").click();
  await expect(menu).toBeVisible();
  await expect(tabla.getByRole("columnheader")).toHaveText(["Día"]);
  // La última columna a la vista no se puede esconder: la tabla no queda vacía.
  await expect(casilla("Día")).toHaveAttribute("aria-disabled", "true");

  // Escape lo cierra y el foco vuelve al botón.
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(boton).toBeFocused();

  // Con el teclado: se abre en la primera casilla que se puede cambiar (Día no), se baja con las
  // flechas y se marca con Espacio.
  await page.keyboard.press("Enter");
  await expect(casilla("Venta")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(casilla("Tickets")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  // El menú mueve el foco de la flecha en la vuelta siguiente: se espera a que llegue antes de
  // marcar, o Espacio cae en la casilla de antes.
  await expect(casilla("Venta")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(tabla.getByRole("columnheader")).toHaveText(["Día", "Venta"]);
  await expect(casilla("Día")).not.toHaveAttribute("aria-disabled", "true");

  // Un clic afuera lo cierra.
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

  // Sin nada filtrado: la zona es un número entero de filas y ninguna queda cortada.
  const sobra = await tabla.locator("section[data-virtual]").evaluate((zona) => {
    const fila = zona.querySelector("tbody tr[data-row]")?.getBoundingClientRect().height ?? 0;
    const resto = zona.clientHeight % fila;
    return Math.min(resto, fila - resto);
  });
  expect(sobra).toBeLessThanOrEqual(1);

  // Buscar deja las filas que calzan, con el total de lo filtrado y el de todas.
  const general = (await tabla.locator('tfoot tr[data-total="all"] td').nth(1).textContent()) ?? "";
  await buscador.fill("3900");
  await expect(filas).toHaveCount(1);
  const filtrado = tabla.locator('tfoot tr[data-total="filtered"]');
  await expect(filtrado).toContainText("Total filtrado");
  // Con una sola fila, el total filtrado dice lo mismo que ella.
  await expect(filtrado.locator("td").nth(1)).toHaveText(
    (await filas.first().locator("td").nth(1).textContent()) ?? "",
  );
  await expect(tabla.locator('tfoot tr[data-total="all"]')).toContainText("Total sin filtrar");
  await expect(tabla.locator('tfoot tr[data-total="all"] td').nth(1)).toHaveText(general);
  await buscador.fill("nada que exista");
  await expect(tabla.getByText("Ninguna fila coincide con lo que se busca.")).toBeVisible();
  await tabla.getByRole("button", { name: "Quitar filtros" }).click();
  // El botón se va: el foco queda en el buscador y no al principio del documento.
  await expect(buscador).toBeFocused();
  await expect(buscador).toHaveValue("");

  // Filtrar por un rango y elegir lo filtrado: cada filtro es una ficha que se abre al tocarla.
  await tabla.getByRole("button", { name: "Filtros", exact: true }).click();
  const fichas = tabla.getByRole("group", { name: "Filtros" });
  await fichas.getByRole("button", { name: "Venta", exact: true }).click();
  await page.getByRole("spinbutton", { name: "Venta desde" }).fill("3800");
  await expect(filas).toHaveCount(2);
  // Escape cierra el cuadro y el foco vuelve a la ficha, que dice lo elegido.
  await page.keyboard.press("Escape");
  await expect(fichas.getByRole("button", { name: "Venta: desde 3800" })).toBeFocused();
  await expect(tabla.getByRole("button", { name: "Filtros (1)" })).toBeVisible();
  await tabla.getByRole("checkbox", { name: "Elegir todas las filas" }).check();
  await expect(tabla.getByRole("status").filter({ hasText: "elegidas" })).toHaveText(
    "2 filas elegidas",
  );

  // La elección sigue al quitar el filtro, y se pueden ver solo las elegidas.
  await tabla.getByRole("button", { name: "Quitar filtros" }).click();
  await expect(filas.nth(2)).toBeVisible();
  await tabla.getByRole("button", { name: "Ver solo las elegidas" }).click();
  await expect(filas).toHaveCount(2);
  await tabla.getByRole("button", { name: "Quitar selección" }).click();
  await expect(filas.nth(2)).toBeVisible();
  await expect(buscador).toBeFocused();

  // Desmarcar la última elegida también saca el «solo las elegidas»: la siguiente no filtra sola.
  const primera = filas.first().getByRole("checkbox");
  await primera.check();
  await tabla.getByRole("button", { name: "Ver solo las elegidas" }).click();
  await expect(filas).toHaveCount(1);
  await primera.uncheck();
  await expect(filas.nth(2)).toBeVisible();
  await primera.check();
  await expect(filas.nth(2)).toBeVisible();
});
