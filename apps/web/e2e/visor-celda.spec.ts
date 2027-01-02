/**
 * A widget's cell measures the same in its four states, on desktop (ADR 0182): the state panel
 * takes the cell the grid gives it and not its own height, so the page does not jump when the data
 * arrives.
 */
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { crearPagina, prepararDataset, textosDe } from "./visor";
import {
  abiertas,
  capturadorEn,
  comprobarQueLaCeldaNoCambia,
  fuenteControlada,
  LOW_WIDGETS,
  outOfItsCell,
  recorrerEstados,
  responder,
  WIDGETS_DE_LA_CELDA,
} from "./visor-celda";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("escritorio: la celda mide lo mismo cargando, sin datos, con error y con datos", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  await crearPagina(page, dataset, "celda", WIDGETS_DE_LA_CELDA);
  await fuenteControlada(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/celda`);
  const textos = await textosDe("es");
  const pasos = await recorrerEstados(page, textos, capturadorEn(page, "escritorio"));
  comprobarQueLaCeldaNoCambia(pasos);
});

test("the lowest cell says what state it is in without going out of it, on the page, on a phone and in the editor", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  const low = await crearPagina(page, dataset, "low", LOW_WIDGETS);
  await fuenteControlada(page);
  const states = page.locator("[data-mx-state-slot]");
  const ids = LOW_WIDGETS.map(({ id }) => id);
  const heights = () =>
    page
      .locator("[data-mx-cell]")
      .evaluateAll((cells) => cells.map((one) => Math.round(one.getBoundingClientRect().height)));

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 2000 });
    await page.goto(`/w/${ESPACIO.direccion}/p/low`);
    await expect.poll(() => abiertas(page)).toBe(1);
    await expect(states).toHaveCount(ids.length);
    expect(await outOfItsCell(page), `loading, ${width} px`).toEqual([]);
    const loading = await heights();
    for (const [at, id] of ids.entries()) await responder(page, id, at % 2 ? "error" : "vacio");
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(states).toHaveCount(ids.length);
    expect(await outOfItsCell(page), `empty and failed, ${width} px`).toEqual([]);
    expect(await heights(), `the same height, ${width} px`).toEqual(loading);
  }

  await page.setViewportSize({ width: 1440, height: 2000 });
  await page.goto(`/w/${ESPACIO.direccion}/pages/${low.pageId}`);
  await expect(states).toHaveCount(ids.length);
  expect(await outOfItsCell(page), "loading, in the editor").toEqual([]);
});
