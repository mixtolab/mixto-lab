/**
 * Los widgets de indicadores en el visor, en escritorio (tarea 12 de F2, ADR 0173): la tarjeta, la
 * fila y el medidor se dibujan con sus números, en español y en inglés, y cada uno dice su estado
 * cuando no tiene datos. La ruta de datos (tarea 8) la reemplaza el navegador.
 */
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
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

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

const caja = async (page: Parameters<typeof celda>[0], titulo: string) => {
  const medida = await celda(page, titulo).boundingBox();
  expect(medida, titulo).not.toBeNull();
  return medida ?? { x: 0, y: 0, width: 0, height: 0 };
};

test("los indicadores se dibujan con sus números, en es y en en; las cuatro tarjetas comparten renglón y ninguna celda queda más alta que su contenido", async ({
  page,
  context,
}) => {
  // It measures where things end up, not how they arrive (ADR 0302).
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "indicadores", WIDGETS_INDICADORES);
  await fuenteDeIndicadores(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/indicadores`);
  await comprobarIndicadores(page, "es");

  // Las cuatro tarjetas van lado a lado, del mismo alto, y la fila debajo, a todo el ancho.
  const tarjetas = await Promise.all(
    ["Venta neta", "Unidades", "Conversión", "Devoluciones"].map((titulo) => caja(page, titulo)),
  );
  const primera = tarjetas[0] ?? { x: 0, y: 0, width: 0, height: 0 };
  expect(tarjetas.map((t) => t.y)).toEqual(tarjetas.map(() => primera.y));
  expect(tarjetas.map((t) => t.height)).toEqual(tarjetas.map(() => primera.height));
  expect(tarjetas.map((t) => t.x)).toEqual([...tarjetas.map((t) => t.x)].sort((a, b) => a - b));
  const fila = await caja(page, "Resumen de la semana");
  expect(fila.y).toBeGreaterThan(primera.y + primera.height);
  expect(fila.width).toBeGreaterThan(primera.width * 4);

  // La celda mide lo que piden sus dos filas de grilla: el contenido no la estira ni la deja vacía.
  // El minigráfico llega hasta abajo de la tarjeta, sin hueco entre él y el texto de arriba.
  const venta = celda(page, "Venta neta");
  const dibujo = await venta.getByRole("img").boundingBox();
  const borde = await venta.evaluate((e) => {
    const estilo = getComputedStyle(e);
    return {
      abajo: e.getBoundingClientRect().bottom - Number.parseFloat(estilo.paddingBottom),
      minimo: Number.parseFloat(estilo.minHeight),
    };
  });
  expect(primera.height).toBeCloseTo(borde.minimo, 0);
  // La fila pide una sola fila de grilla y crece a su contenido: debajo de la variación solo
  // queda el relleno de la celda.
  const celdaFila = celda(page, "Resumen de la semana");
  const ultimo = await celdaFila.locator("[data-direction]").last().boundingBox();
  const fondo = await celdaFila.evaluate(
    (e) => e.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(e).paddingBottom),
  );
  expect(Math.abs((ultimo?.y ?? 0) + (ultimo?.height ?? 0) - fondo)).toBeLessThan(6);
  expect(Math.abs((dibujo?.y ?? 0) + (dibujo?.height ?? 0) - borde.abajo)).toBeLessThan(6);

  // El arco del medidor entra entero en su celda y su cifra queda dentro del arco.
  const medidor = celda(page, "Meta de la semana");
  const arco = await medidor.locator("svg").first().boundingBox();
  const cifra = await cifraDelMedidor(page, "Meta de la semana");
  const celdaMedidor = await caja(page, "Meta de la semana");
  expect(arco?.width ?? 0).toBeLessThanOrEqual(celdaMedidor.width);
  expect(cifra.left).toBeGreaterThan(arco?.x ?? 0);
  expect(cifra.right).toBeLessThan((arco?.x ?? 0) + (arco?.width ?? 0));
  expect(cifra.bottom).toBeLessThanOrEqual((arco?.y ?? 0) + (arco?.height ?? 0) + 4);

  // Las viñetas llenan el ancho de su celda sin estirarla (segunda tanda, ADR 0209).
  await comprobarVineta(page, "Venta contra la meta");
  await comprobarVineta(page, "Devoluciones del mes");

  await context.addCookies([
    { name: cookieName(LOCALE_COOKIE, false), value: "en", url: page.url() },
  ]);
  await page.reload();
  await comprobarIndicadores(page, "en");
});

test("cada indicador dice su estado: cargando, sin datos y con error, en es y en en", async ({
  page,
  context,
}) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "estados", WIDGETS_ESTADOS);
  await fuenteDeIndicadores(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/estados`);
  await comprobarEstados(page, "es");

  await context.addCookies([
    { name: cookieName(LOCALE_COOKIE, false), value: "en", url: page.url() },
  ]);
  await page.reload();
  await comprobarEstados(page, "en");
});

test("el nombre largo de un indicador se lee entero, partido en renglones", async ({ page }) => {
  const dataset = await prepararVentas(page);
  await crearPagina(page, dataset, "nombre-largo", WIDGETS_NOMBRE_LARGO);
  await fuenteDeIndicadores(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/nombre-largo`);
  await comprobarNombreLargo(page);
});
