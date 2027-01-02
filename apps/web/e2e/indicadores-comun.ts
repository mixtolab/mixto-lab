/** What the KPI walkthroughs check, on desktop and on a phone. */
import { expect, type Page } from "./fixtures";
import {
  ESTADOS,
  NOMBRE_LARGO,
  NOMBRES_DE_ESTADO,
  TEXTO_DESTACADO,
  tituloDeEstado,
} from "./indicadores";

/** The app texts in each language, read from the keys: none is copied here. */
async function textos(idioma: "es" | "en") {
  const { default: m } = await import(`../messages/${idioma}.json`, { with: { type: "json" } });
  return m;
}

export const celda = (page: Page, titulo: string) =>
  page.getByRole("region", { name: titulo, exact: true });

/** The text of a cell with the hard spaces of the numbers turned into plain spaces. */
const llano = async (page: Page, titulo: string) =>
  ((await celda(page, titulo).textContent()) ?? "").replace(/\s+/g, " ");

/**
 * The cards, the row and the gauges show their numbers, written with the workspace language (`es`),
 * and their texts in the screen language. What is below is drawn on approaching: the page is gone
 * through before looking.
 */
export async function comprobarIndicadores(page: Page, idioma: "es" | "en"): Promise<void> {
  const { widgets: w } = await textos(idioma);
  const con = (texto: string, valores: Record<string, string>) =>
    Object.entries(valores).reduce((t, [clave, valor]) => t.replace(`{${clave}}`, valor), texto);

  // The figure goes abbreviated from a million up, and its change is relative: (48,2 − 45,4) /
  // 45,4. On reloading, the browser may leave the page scrolled down: without going back to the
  // cell, whether its data arrives depends on whether one looked before or after it scrolled.
  const venta = celda(page, "Venta neta");
  await venta.scrollIntoViewIfNeeded();
  await expect(venta.locator("[data-direction=up]")).toBeVisible();
  const textoVenta = await llano(page, "Venta neta");
  expect(textoVenta).toContain("48,2 M");
  expect(textoVenta).toContain("+6,2 %");
  expect(textoVenta).toContain(con(w.shared.versus, { value: "45,4 M" }));
  expect(textoVenta).toContain(con(w.shared.goalProgress, { percent: "101,5 %", goal: "47,5 M" }));
  expect(textoVenta).toContain(w.shared.delta.up);
  // The sparkline, said in words, and its table in date order (the response arrives reversed).
  await expect(venta.getByRole("img")).toHaveAccessibleName(
    con(w.shared.trendSummary, { from: "41", to: "52", min: "40", max: "52" }),
  );
  await expect(venta.getByRole("row")).toHaveCount(14);
  // The words of a date are of the screen, not of the format (ADR 0372).
  const primerDia = { es: "1 mar 2026", en: "Mar 1, 2026" }[idioma];
  await expect(venta.getByRole("rowheader").first()).toHaveText(primerDia);

  // Under a million, whole.
  expect(await llano(page, "Unidades")).toContain("182.430");
  expect(await llano(page, "Unidades")).toContain(con(w.shared.versus, { value: "176.940" }));

  // Between two percentages the change goes in points: 23,8 % − 24,4 %.
  const conversion = await llano(page, "Conversión");
  expect(conversion).toContain("23,8 %");
  expect(conversion).toContain(con(w.shared.points, { value: "-0,6" }));
  await expect(celda(page, "Conversión").locator("[data-direction=down]")).toBeVisible();

  const fila = celda(page, "Resumen de la semana");
  await fila.scrollIntoViewIfNeeded();
  await expect(fila.getByRole("term")).toHaveText([
    "Venta neta",
    "Unidades",
    "Conversión",
    "Devoluciones",
  ]);
  const textoFila = await llano(page, "Resumen de la semana");
  for (const parte of ["48,2 M", "182.430", "+3,1 %", "23,8 %", "2,9 %"]) {
    expect(textoFila).toContain(parte);
  }
  expect(textoFila).toContain(con(w.shared.points, { value: "+0,4" }));
  expect(textoFila).toContain(w.shared.delta.down);

  // 35,6 M of 47,5 M: 74,9 %. The gauge carries the value written, with its decimal.
  const medidor = celda(page, "Meta de la semana");
  await medidor.scrollIntoViewIfNeeded();
  await expect(medidor.getByRole("meter", { name: w.goalGauge.label })).toHaveAttribute(
    "value",
    "74.9",
  );
  const textoMedidor = await llano(page, "Meta de la semana");
  expect(textoMedidor).toContain("74,9 %");
  expect(textoMedidor).toContain("35,6 M");
  expect(textoMedidor).toContain("47,5 M");

  // The goal written in the options: 600 of 800.
  const escrito = celda(page, "Meta escrita a mano");
  await escrito.scrollIntoViewIfNeeded();
  await expect(escrito.getByRole("meter")).toHaveAttribute("value", "75");
  expect(await llano(page, "Meta escrita a mano")).toContain("75,0 %");
  expect(await llano(page, "Meta escrita a mano")).toMatch(/600 \S+ 800/);

  // The highlighted number: the figure and the page text, with its line break (ADR 0209).
  const destacado = celda(page, "Clientes nuevos");
  await destacado.scrollIntoViewIfNeeded();
  await expect(destacado.locator("[data-figure]")).toHaveText("1284");
  await expect(destacado.getByText(TEXTO_DESTACADO.split("\n")[0] ?? "")).toBeVisible();
  const renglones = await destacado
    .locator("p")
    .last()
    .evaluate((e) => {
      const alto = e.getBoundingClientRect().height;
      return alto / Number.parseFloat(getComputedStyle(e).lineHeight);
    });
  expect(renglones).toBeGreaterThanOrEqual(2);
  expect(await llano(page, "Pedidos a tiempo")).toContain("93,2 %");

  // The bullet: 35,6 M on a scale from 0 to 50 M, with the goal of 47,5 M and three ranges.
  const vineta = celda(page, "Venta contra la meta");
  await vineta.scrollIntoViewIfNeeded();
  await expect(vineta.getByRole("img")).toHaveAccessibleName(
    [
      con(w.bulletChart.summary, { value: "35,6 M", start: "0", end: "50 M" }),
      con(w.bulletChart.summaryGoal, { goal: "47,5 M" }),
      con(w.bulletChart.summaryThreeRanges, { first: "20 M", second: "40 M", third: "50 M" }),
    ].join(" "),
  );
  const avance = (valores: Record<string, string>) =>
    con(w.bulletChart.progress.replace(/<\/?v>/g, ""), valores);
  expect(await llano(page, "Venta contra la meta")).toContain(
    avance({ percent: "74,9 %", goal: "47,5 M" }),
  );
  // The options one: 5 returns with a goal of 3, where good is going down: it is not marked.
  const escrita = celda(page, "Devoluciones del mes");
  await escrita.scrollIntoViewIfNeeded();
  await expect(escrita.locator("[data-reached]")).toHaveCount(0);
  expect(await llano(page, "Devoluciones del mes")).toContain(
    avance({ percent: "166,7 %", goal: "3" }),
  );
}

/**
 * The bullet drawing takes the width of its cell, and the cell ends where its content does: it
 * measures at least what its two grid rows ask, and no more than what it says.
 */
export async function comprobarVineta(page: Page, titulo: string): Promise<void> {
  const caja = celda(page, titulo);
  await caja.scrollIntoViewIfNeeded();
  const medida = await caja.evaluate((e) => {
    const estilo = getComputedStyle(e);
    const dibujo = e.querySelector("figure")?.getBoundingClientRect();
    const r = e.getBoundingClientRect();
    return {
      alto: r.height,
      minimo: Number.parseFloat(estilo.minHeight),
      // What is left under the last thing it says, without the padding.
      libre:
        r.bottom -
        Number.parseFloat(estilo.paddingBottom) -
        Math.max(...[...e.querySelectorAll("*")].map((x) => x.getBoundingClientRect().bottom)),
      // The inner width: without the border (`clientWidth`) and without the padding.
      ancho:
        e.clientWidth -
        Number.parseFloat(estilo.paddingLeft) -
        Number.parseFloat(estilo.paddingRight),
      dibujo: dibujo?.width ?? 0,
    };
  });
  expect(medida.alto).toBeGreaterThanOrEqual(medida.minimo);
  if (medida.alto > medida.minimo + 1) expect(medida.libre).toBeLessThan(6);
  expect(medida.dibujo).toBeCloseTo(medida.ancho, 0);
}

/**
 * The tight box of the text of the figure that goes inside the gauge arc, without the air of its line.
 */
export const cifraDelMedidor = (page: Page, titulo: string) =>
  celda(page, titulo)
    .locator("svg ~ p > span")
    .evaluate((cifra) => {
      const rango = document.createRange();
      rango.selectNodeContents(cifra);
      const { left, right, bottom } = rango.getBoundingClientRect();
      return { left, right, bottom };
    });

/**
 * Each type, loading, without data and with error: the state is drawn by the viewer with the state
 * catalog (ADR 0161) and the widget does not appear. The other widgets of the page do not notice.
 */
export async function comprobarEstados(page: Page, idioma: "es" | "en"): Promise<void> {
  const m = await textos(idioma);
  for (const tipo of NOMBRES_DE_ESTADO) {
    for (const estado of ESTADOS) {
      const caja = celda(page, tituloDeEstado(tipo, estado));
      await caja.scrollIntoViewIfNeeded();
      const esperado = {
        cargando: m.dataStates.loading.title,
        vacio: m.dataStates.empty.title,
        falla: m.viewer.sourceErrors.timeout,
      }[estado];
      await expect(caja).toContainText(esperado);
      // No KPI figure or drawing in a cell that has no data.
      await expect(caja.locator("[data-direction], meter, dl, [data-figure]")).toHaveCount(0);
    }
  }
}

/**
 * The 60-letter name of the row is read whole: it does not overflow its box (cut with an ellipsis,
 * the whole text measures more than what is seen) and, since it does not fit on one line, it breaks
 * into more than one.
 */
export async function comprobarNombreLargo(page: Page): Promise<void> {
  const nombre = celda(page, "Resumen de la semana").getByRole("term").first();
  await expect(nombre).toHaveText(NOMBRE_LARGO);
  const medida = await nombre.evaluate((e) => ({
    entero: e.scrollWidth,
    visible: e.clientWidth,
    alto: e.getBoundingClientRect().height,
    renglon: Number.parseFloat(getComputedStyle(e).lineHeight),
  }));
  expect(medida.entero).toBeLessThanOrEqual(medida.visible);
  expect(medida.alto).toBeGreaterThan(medida.renglon * 1.5);
}
