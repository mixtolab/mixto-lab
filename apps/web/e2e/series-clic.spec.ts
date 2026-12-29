/**
 * The click on a series chart, on desktop (ADR 0205): with the mouse, a point and a category of the
 * bars, the line and the combo change the page variables as ADR 0195 says. It is the first test of
 * the step through React (`WidgetChart` → `ChartCanvas`).
 */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { prepararSeries } from "./series";
import { comprobarClic, conRaton, publicarClic } from "./series-clic";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("escritorio: un clic en un punto o en una categoría de un gráfico de series escribe la variable", async ({
  page,
}) => {
  const dataset = await prepararSeries(page);
  await publicarClic(page, dataset);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await comprobarClic(page, conRaton);
});
