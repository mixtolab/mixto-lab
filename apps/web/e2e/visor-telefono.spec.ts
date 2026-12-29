/**
 * The viewer on a phone (390×844): the same page, full width and without scrolling sideways (ADR
 * 0166).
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
  // A new navigation and not `reload()`: on reloading, the browser goes back to where the page was,
  // here the end, sometimes before the viewer looks at which cells are near (ADR 0172).
  await page.goto(page.url());
  await comprobarEstados(page, await textosDe("en"));
  await sinDesbordeHorizontal(page, "visor en inglés");
});
