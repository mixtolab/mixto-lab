/**
 * Las variables por la ruta de datos de verdad, en escritorio (tareas 8 y 10 de F2, ADR 0185). Lo que
 * hace está en `visor-variables-ruta.ts`.
 */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorrerVariablesPorLaRuta } from "./visor-variables-ruta";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("escritorio: cambiar la variable cambia los datos que salen de la ruta, y un valor que no calza vuelve al de la página", async ({
  page,
  browser,
}) => {
  await recorrerVariablesPorLaRuta(page, browser, { width: 1280, height: 720 });
});
