/** Formulas in a widget (ADR 0274), on desktop. What it does is in `formulas-en-widget.ts`. */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { recorrerFormulas } from "./formulas-en-widget";

test.beforeEach(async () => {
  await resetInstallation();
});

test("escritorio: un widget calcula con sus fórmulas, dice cuáles usa y qué variable falta elegir", async ({
  page,
  browser,
}) => {
  await recorrerFormulas(page, browser, { width: 1280, height: 720 });
});
