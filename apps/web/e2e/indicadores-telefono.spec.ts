/**
 * The KPI widgets in the viewer, on a phone (390 px; task 12 of F2, ADR 0173): the cards and the
 * gauges go two by two, the row full width with its KPIs two by two, and nothing forces one to
 * scroll sideways. The data route (task 8) is replaced by the browser.
 */
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { ESPACIO } from "./helpers";
import {
  fuenteDeIndicadores,
  prepararVentas,
  WIDGETS_ESTADOS,
  WIDGETS_INDICADORES,
  WIDGETS_NOMBRE_LARGO,
} from "./indicadores";
import {
  celda,
  cifraDelMedidor,
  comprobarEstados,
  comprobarIndicadores,
  comprobarNombreLargo,
  comprobarVineta,
} from "./indicadores-comun";
import { crearPagina } from "./visor";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono (390 px): las tarjetas y los medidores van de a dos y la fila a lo ancho, en es y en en, sin desplazarse de lado", async ({
  page,
  context,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "indicadores", WIDGETS_INDICADORES);
  await fuenteDeIndicadores(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/indicadores`);
  await comprobarIndicadores(page, "es");
  await sinDesbordeHorizontal(page, "indicadores");

  const caja = async (titulo: string) => {
    const medida = await celda(page, titulo).evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y + window.scrollY, width: r.width, right: r.right };
    });
    return medida;
  };
  // Two by two: Venta neta and Unidades share a line; Conversión drops to the next.
  const [venta, unidades, conversion] = await Promise.all(
    ["Venta neta", "Unidades", "Conversión"].map(caja),
  );
  expect(unidades?.y).toBe(venta?.y);
  expect(unidades?.x ?? 0).toBeGreaterThan(venta?.right ?? 0);
  expect(conversion?.y ?? 0).toBeGreaterThan(venta?.y ?? 0);
  expect(conversion?.x).toBe(venta?.x);
  // The row takes the whole width and splits its four KPIs into two lines of two.
  const fila = await caja("Resumen de la semana");
  expect(fila.width).toBeGreaterThan(300);
  const terminos = await celda(page, "Resumen de la semana")
    .getByRole("term")
    .evaluateAll((lista) => lista.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(terminos[1]).toBe(terminos[0]);
  expect(terminos[3]).toBe(terminos[2]);
  expect(terminos[2] ?? 0).toBeGreaterThan(terminos[0] ?? 0);
  // The gauge figure fits inside its arc also in the narrow cell.
  const medidor = celda(page, "Meta de la semana");
  const arco = await medidor.locator("svg").first().boundingBox();
  const cifra = await cifraDelMedidor(page, "Meta de la semana");
  expect(cifra.left).toBeGreaterThan(arco?.x ?? 0);
  expect(cifra.right).toBeLessThan((arco?.x ?? 0) + (arco?.width ?? 0));

  // The bullets fill the width of their cell without stretching it (second batch, ADR 0209).
  await comprobarVineta(page, "Venta contra la meta");
  await comprobarVineta(page, "Devoluciones del mes");
  // The highlighted number asks for one row and grows up to its text: no gap is left below (ADR
  // 0209).
  const destacado = celda(page, "Clientes nuevos");
  const texto = await destacado.locator("p").last().boundingBox();
  const fondo = await destacado.evaluate(
    (e) => e.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(e).paddingBottom),
  );
  expect(Math.abs((texto?.y ?? 0) + (texto?.height ?? 0) - fondo)).toBeLessThan(6);

  await context.addCookies([
    { name: cookieName(LOCALE_COOKIE, false), value: "en", url: page.url() },
  ]);
  await page.reload();
  await comprobarIndicadores(page, "en");
  await sinDesbordeHorizontal(page, "indicadores en inglés");
});

test("teléfono (390 px): cada indicador dice su estado, en es y en en, sin desplazarse de lado", async ({
  page,
  context,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "estados", WIDGETS_ESTADOS);
  await fuenteDeIndicadores(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/estados`);
  await comprobarEstados(page, "es");
  await sinDesbordeHorizontal(page, "estados");

  await context.addCookies([
    { name: cookieName(LOCALE_COOKIE, false), value: "en", url: page.url() },
  ]);
  await page.reload();
  await comprobarEstados(page, "en");
  await sinDesbordeHorizontal(page, "estados en inglés");
});

test("teléfono (390 px): el nombre largo de un indicador se lee entero, partido en renglones", async ({
  page,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "nombre-largo", WIDGETS_NOMBRE_LARGO);
  await fuenteDeIndicadores(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/nombre-largo`);
  await comprobarNombreLargo(page);
});
