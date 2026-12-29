/**
 * The declarative chart in the viewer, on a phone (390 px) (task 16 of F2, ADR 0210): a valid
 * specification is drawn and one that cannot be drawn says in its cell which field fails and why,
 * in Spanish and in English, in light and in dark, without overflowing widthwise.
 */
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { capturar, comprobarDeclarativos, WIDGETS_DECLARATIVOS } from "./declarativo";
import { test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("telefono: la especificación válida se dibuja y la inválida dice su error, en es y en en, en claro y en oscuro", async ({
  page,
  context,
}) => {
  const dataset = await prepararSeries(page);
  await crearPagina(page, dataset, "declarativo", WIDGETS_DECLARATIVOS);
  for (const idioma of ["es", "en"] as const) {
    await context.addCookies([
      { name: cookieName(LOCALE_COOKIE, false), value: idioma, url: new URL(page.url()).origin },
    ]);
    for (const modo of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: modo, reducedMotion: "reduce" });
      await page.goto(`/w/${ESPACIO.direccion}/p/declarativo`);
      await comprobarDeclarativos(page, idioma);
      await sinDesbordeHorizontal(page, `declarativo ${modo} ${idioma}`);
      await capturar(page, `declarativo-telefono-${modo}-${idioma}`);
    }
  }
});
