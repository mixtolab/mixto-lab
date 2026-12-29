/**
 * The click on a series chart, on a phone (390 px, with taps) (ADR 0205): a tap on a point and on a
 * category of the bars, the line and the combo change the page variables as ADR 0195 says.
 */
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { prepararSeries } from "./series";
import { comprobarClic, conDedo, publicarClic } from "./series-clic";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test.beforeEach(async () => {
  await resetInstallation();
});

test("telefono: un toque en un punto o en una categoría de un gráfico de series escribe la variable", async ({
  page,
}) => {
  const dataset = await prepararSeries(page);
  await publicarClic(page, dataset);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await comprobarClic(page, conDedo);
});
