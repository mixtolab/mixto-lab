/**
 * Los widgets de series en el visor, en teléfono (390 px) (tarea 14 de F2, ADR 0192): la línea con su
 * proyección y sus marcas, las barras y el combinado de dos ejes se dibujan con sus números, en
 * español y en inglés, en claro y en oscuro. Los datos llegan por la ruta de datos de verdad.
 */
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { capturar, comprobarSeries, prepararSeries, WIDGETS_SERIES } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("telefono: la línea, las barras y el combinado se dibujan con sus números, en es y en en, en claro y en oscuro", async ({
  page,
  context,
}) => {
  const dataset = await prepararSeries(page);
  await crearPagina(page, dataset, "series", WIDGETS_SERIES);
  for (const idioma of ["es", "en"] as const) {
    await context.addCookies([
      { name: cookieName(LOCALE_COOKIE, false), value: idioma, url: new URL(page.url()).origin },
    ]);
    for (const modo of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: modo, reducedMotion: "reduce" });
      await page.goto(`/w/${ESPACIO.direccion}/p/series`);
      await comprobarSeries(page, idioma);
      await sinDesbordeHorizontal(page, `series ${modo} ${idioma}`);
      await capturar(page, `series-telefono-${modo}-${idioma}`);
    }
  }
});
