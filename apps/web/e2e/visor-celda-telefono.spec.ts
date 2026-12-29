/**
 * A widget's cell measures the same in its four states, on a phone (ADR 0182): the state panel
 * takes the cell the grid gives it and not its own height, so the page does not jump when the data
 * arrives.
 */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { crearPagina, prepararDataset, textosDe } from "./visor";
import {
  capturadorEn,
  comprobarQueLaCeldaNoCambia,
  fuenteControlada,
  recorrerEstados,
  WIDGETS_DE_LA_CELDA,
} from "./visor-celda";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono (390 px): la celda mide lo mismo cargando, sin datos, con error y con datos", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  await crearPagina(page, dataset, "celda", WIDGETS_DE_LA_CELDA);
  await fuenteControlada(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/celda`);
  const textos = await textosDe("es");
  const pasos = await recorrerEstados(page, textos, capturadorEn(page, "telefono"));
  comprobarQueLaCeldaNoCambia(pasos);
});
