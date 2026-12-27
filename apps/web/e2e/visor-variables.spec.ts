/**
 * Las variables del visor en escritorio (tarea 10 de F2, ADR 0178): la dirección reproduce la
 * vista para dos personas, cambiar una variable pide solo lo que la usa y lo inválido se dice.
 */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorrerVariables } from "./visor-variables";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("un enlace compartido reproduce la vista exacta y cambiar un filtro pide solo lo que lo usa", async ({
  page,
  browser,
}) => {
  const contexto = await browser.newContext({ viewport: page.viewportSize() });
  await recorrerVariables(page, () => contexto.newPage());
  await contexto.close();
});
