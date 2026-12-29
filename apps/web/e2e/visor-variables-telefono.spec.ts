/**
 * The viewer variables on a phone (390×844): the same path of two people with one link, without
 * scrolling sideways (ADR 0178).
 */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorrerVariables } from "./visor-variables";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono (390 px): el enlace compartido reproduce la vista exacta", async ({
  page,
  browser,
}) => {
  const contexto = await browser.newContext({ viewport: page.viewportSize() });
  await recorrerVariables(page, () => contexto.newPage());
  await contexto.close();
});
