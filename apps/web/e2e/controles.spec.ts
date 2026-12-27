/**
 * El recorrido de resumen a detalle en escritorio (tarea 17 de F2, ADR 0195): los controles, la selección
 * cruzada desde la fila de indicadores y la navegación con contexto, con el botón de atrás. Lo que
 * hace está en `controles.ts`.
 */

import { dosCambiosSeguidos, recorrerResumenADetalle } from "./controles";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("del resumen al detalle con la región y la métrica elegidas, y de vuelta con el botón de atrás", async ({
  page,
  browser,
}) => {
  await recorrerResumenADetalle(page, browser, { width: 1280, height: 720 }, "escritorio");
});

test("dos controles tocados seguidos, antes de que responda el servidor, quedan los dos", async ({
  page,
  browser,
}) => {
  await dosCambiosSeguidos(page, browser, { width: 1280, height: 720 });
});
