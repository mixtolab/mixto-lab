/**
 * El clic en un gráfico de series, en escritorio (ADR 0205): con el ratón, un punto y una
 * categoría de las barras, de la línea y del combinado cambian las variables de la página como
 * dice el ADR 0195. Es la primera prueba del paso por React (`WidgetChart` → `ChartCanvas`).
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
