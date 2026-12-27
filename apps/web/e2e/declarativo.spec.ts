/**
 * El gráfico declarativo en el visor, en escritorio (tarea 16 de F2, ADR 0210): una especificación
 * válida se dibuja y una que no se puede dibujar dice en su celda qué campo falla y por qué, en
 * español y en inglés, en claro y en oscuro. Lo que nunca se puede dibujar no se publica. Los datos
 * llegan por la ruta de datos de verdad.
 */
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { resetInstallation } from "./db";
import {
  capturar,
  comprobarDeclarativos,
  comprobarNombresRaros,
  comprobarRechazoAlPublicar,
  WIDGETS_CON_NOMBRES_RAROS,
  WIDGETS_DECLARATIVOS,
} from "./declarativo";
import { test } from "./fixtures";
import { ESPACIO } from "./helpers";
import { prepararSeries } from "./series";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("escritorio: la especificación válida se dibuja y la inválida dice su error, en es y en en, en claro y en oscuro", async ({
  page,
  context,
}) => {
  const dataset = await prepararSeries(page);
  await comprobarRechazoAlPublicar(page, dataset);
  await crearPagina(page, dataset, "declarativo", WIDGETS_DECLARATIVOS);
  for (const idioma of ["es", "en"] as const) {
    await context.addCookies([
      { name: cookieName(LOCALE_COOKIE, false), value: idioma, url: new URL(page.url()).origin },
    ]);
    for (const modo of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: modo, reducedMotion: "reduce" });
      await page.goto(`/w/${ESPACIO.direccion}/p/declarativo`);
      await comprobarDeclarativos(page, idioma);
      await capturar(page, `declarativo-escritorio-${modo}-${idioma}`);
    }
  }
});

test("escritorio: un nombre como «__proto__» se dibuja como texto y no cambia la página", async ({
  page,
}) => {
  const dataset = await prepararSeries(page);
  await crearPagina(page, dataset, "nombres", WIDGETS_CON_NOMBRES_RAROS);
  await page.goto(`/w/${ESPACIO.direccion}/p/nombres`);
  await comprobarNombresRaros(page);
});
