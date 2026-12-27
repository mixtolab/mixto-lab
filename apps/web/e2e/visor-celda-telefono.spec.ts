/**
 * La celda de un widget mide lo mismo en sus cuatro estados, en teléfono (ADR 0182): el
 * panel de estado ocupa la celda que la grilla le da y no su propio alto, así la página no salta
 * cuando llegan los datos.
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
