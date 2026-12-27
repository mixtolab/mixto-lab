/**
 * El clic en un gráfico de series, en teléfono (390 px, con toques) (ADR 0205): un toque en un
 * punto y en una categoría de las barras, de la línea y del combinado cambian las variables de la
 * página como dice el ADR 0195.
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
