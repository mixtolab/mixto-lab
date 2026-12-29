/**
 * The summary-to-detail walkthrough on a phone (task 17 of F2, ADR 0195): the controls, cross selection
 * from the KPI row and navigation with context, with the back button. What it does is in
 * `controles.ts`.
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
