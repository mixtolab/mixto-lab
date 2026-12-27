/**
 * El visor en teléfono (390×844): la misma página, a lo ancho y sin desplazarse de lado (ADR 0166).
 */
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import {
  celda,
  comprobarEstados,
  crearPagina,
  fuenteDeDatosDePrueba,
  prepararDataset,
  textosDe,
  WIDGETS,
} from "./visor";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono (390 px): la página de varios widgets se dibuja apilada, cada uno en su estado, sin desplazarse de lado", async ({
  page,
  context,
}) => {
  const dataset = await prepararDataset(page);
  await crearPagina(page, dataset, "prueba", WIDGETS);
  await fuenteDeDatosDePrueba(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/prueba`);
  await comprobarEstados(page, await textosDe("es"));

  let anterior = Number.NEGATIVE_INFINITY;
  const ancho = (await celda(page, "Tiendas listas").boundingBox())?.width ?? 0;
  for (const widget of WIDGETS) {
    const caja = await celda(page, widget.title).evaluate((e) => ({
      top: e.getBoundingClientRect().top + window.scrollY,
      width: e.getBoundingClientRect().width,
    }));
    expect(caja.top).toBeGreaterThan(anterior);
    expect(caja.width).toBe(ancho);
    anterior = caja.top;
  }
  expect(ancho).toBeGreaterThan(300);
  await sinDesbordeHorizontal(page, "visor");

  await context.addCookies([
    { name: cookieName(LOCALE_COOKIE, false), value: "en", url: page.url() },
  ]);
  // Una navegación nueva y no `reload()`: al recargar, el navegador vuelve adonde estaba la página,
  // aquí el final, a veces antes de que el visor mire qué celdas están cerca (ADR 0172).
  await page.goto(page.url());
  await comprobarEstados(page, await textosDe("en"));
  await sinDesbordeHorizontal(page, "visor en inglés");
});
