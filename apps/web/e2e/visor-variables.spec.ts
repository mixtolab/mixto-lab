/**
 * The viewer variables on desktop (task 10 of F2, ADR 0178): the address reproduces the view for
 * two people, changing a variable asks only for what uses it and what is invalid is said.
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
