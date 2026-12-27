/**
 * El recorrido de resumen a detalle en teléfono (tarea 17 de F2, ADR 0195): los controles, la selección
 * cruzada desde la fila de indicadores y la navegación con contexto, con el botón de atrás. Lo que
 * hace está en `controles.ts`.
 */

import { recorrerResumenADetalle } from "./controles";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono: del resumen al detalle con la región y la métrica elegidas, y de vuelta con el botón de atrás", async ({
  page,
  browser,
}) => {
  await recorrerResumenADetalle(page, browser, { width: 390, height: 844 }, "telefono");
});
