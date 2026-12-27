/**
 * La página que se dibuja por partes, en teléfono (390×844) (tarea 8 de F2, ADR 0183). Lo que hace está en `visor-por-partes.ts`.
 */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorrerPorPartes } from "./visor-por-partes";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono (390 px): un lector ve la página dibujarse por partes, con una sola petición de datos", async ({
  page,
  browser,
}) => {
  await recorrerPorPartes(page, browser, { width: 390, height: 844 });
});
