/** Las fórmulas en un widget (ADR 0274), en teléfono. Lo que hace está en `formulas-en-widget.ts`. */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorrerFormulas } from "./formulas-en-widget";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono: un widget calcula con sus fórmulas, dice cuáles usa y qué variable falta elegir", async ({
  page,
  browser,
}) => {
  await recorrerFormulas(page, browser, { width: 390, height: 844 });
});
