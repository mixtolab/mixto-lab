/**
 * Variables through the real data route, on a phone (tasks 8 and 10 of F2, ADR 0185). What it does
 * is in `visor-variables-ruta.ts`.
 */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorrerVariablesPorLaRuta } from "./visor-variables-ruta";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono: cambiar la variable cambia los datos que salen de la ruta, y un valor que no calza vuelve al de la página", async ({
  page,
  browser,
}) => {
  await recorrerVariablesPorLaRuta(page, browser, { width: 390, height: 844 });
});
