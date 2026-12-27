/** Lo que los recorridos de indicadores comprueban, en escritorio y en teléfono. */
import { expect, type Page } from "./fixtures";
import {
  ESTADOS,
  NOMBRE_LARGO,
  NOMBRES_DE_ESTADO,
  TEXTO_DESTACADO,
  tituloDeEstado,
} from "./indicadores";

/** Los textos de la app en cada idioma, leídos de las claves: aquí no se copia ninguno. */
async function textos(idioma: "es" | "en") {
  const { default: m } = await import(`../messages/${idioma}.json`, { with: { type: "json" } });
  return m;
}

export const celda = (page: Page, titulo: string) =>
  page.getByRole("region", { name: titulo, exact: true });

/** El texto de una celda con los espacios duros de los números vueltos espacios simples. */
const llano = async (page: Page, titulo: string) =>
  ((await celda(page, titulo).textContent()) ?? "").replace(/\s+/g, " ");

/**
 * Las tarjetas, la fila y los medidores muestran sus números, escritos con el idioma del espacio
 * (`es`), y sus textos en el idioma de la pantalla. Lo de abajo se dibuja al acercarse: se recorre
 * la página antes de mirar.
 */
export async function comprobarIndicadores(page: Page, idioma: "es" | "en"): Promise<void> {
  const { widgets: w } = await textos(idioma);
  const con = (texto: string, valores: Record<string, string>) =>
    Object.entries(valores).reduce((t, [clave, valor]) => t.replace(`{${clave}}`, valor), texto);

  // La cifra va abreviada desde un millón, y su variación es relativa: (48,2 − 45,4) / 45,4.
  // Al recargar, el navegador puede dejar la página corrida hacia abajo: sin volver a la celda,
  // que sus datos lleguen depende de si se miró antes o después de que se corriera.
  const venta = celda(page, "Venta neta");
  await venta.scrollIntoViewIfNeeded();
  await expect(venta.locator("[data-direction=up]")).toBeVisible();
  const textoVenta = await llano(page, "Venta neta");
  expect(textoVenta).toContain("48,2 M");
  expect(textoVenta).toContain("+6,2 %");
  expect(textoVenta).toContain(con(w.shared.versus, { value: "45,4 M" }));
  expect(textoVenta).toContain(con(w.shared.goalProgress, { percent: "101,5 %", goal: "47,5 M" }));
  expect(textoVenta).toContain(w.shared.delta.up);
  // El minigráfico, dicho con palabras, y su tabla en orden de fecha (la respuesta llega al revés).
  await expect(venta.getByRole("img")).toHaveAccessibleName(
    con(w.shared.trendSummary, { from: "41", to: "52", min: "40", max: "52" }),
  );
  await expect(venta.getByRole("row")).toHaveCount(14);
  await expect(venta.getByRole("rowheader").first()).toHaveText("1 mar 2026");

  // Bajo el millón, entera.
  expect(await llano(page, "Unidades")).toContain("182.430");
  expect(await llano(page, "Unidades")).toContain(con(w.shared.versus, { value: "176.940" }));

  // Entre dos porcentajes la variación va en puntos: 23,8 % − 24,4 %.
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

  // 35,6 M de 47,5 M: 74,9 %. El medidor lleva el valor escrito, con su decimal.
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

  // La meta escrita en las opciones: 600 de 800.
  const escrito = celda(page, "Meta escrita a mano");
  await escrito.scrollIntoViewIfNeeded();
  await expect(escrito.getByRole("meter")).toHaveAttribute("value", "75");
  expect(await llano(page, "Meta escrita a mano")).toContain("75,0 %");
  expect(await llano(page, "Meta escrita a mano")).toMatch(/600 \S+ 800/);

  // El número destacado: la cifra y el texto de la página, con su salto de renglón (ADR 0209).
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

  // La viñeta: 35,6 M sobre una escala de 0 a 50 M, con la meta de 47,5 M y tres rangos.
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
  // La de las opciones: 5 devoluciones con meta de 3, donde lo bueno es bajar: no se marca.
  const escrita = celda(page, "Devoluciones del mes");
  await escrita.scrollIntoViewIfNeeded();
  await expect(escrita.locator("[data-reached]")).toHaveCount(0);
  expect(await llano(page, "Devoluciones del mes")).toContain(
    avance({ percent: "166,7 %", goal: "3" }),
  );
}

/**
 * El dibujo de la viñeta ocupa el ancho de su celda sin pedirle alto: la celda mide lo que piden
 * sus dos filas de grilla, y la barra y la raya de la meta quedan dentro del dibujo.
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
      // El ancho de adentro: sin el borde (`clientWidth`) y sin el relleno.
      ancho:
        e.clientWidth -
        Number.parseFloat(estilo.paddingLeft) -
        Number.parseFloat(estilo.paddingRight),
      dibujo: dibujo?.width ?? 0,
    };
  });
  expect(medida.alto).toBeCloseTo(medida.minimo, 0);
  expect(medida.dibujo).toBeCloseTo(medida.ancho, 0);
}

/** La caja justa del texto de la cifra que va dentro del arco del medidor, sin el aire de su línea. */
export const cifraDelMedidor = (page: Page, titulo: string) =>
  celda(page, titulo)
    .locator("svg + p > span")
    .evaluate((cifra) => {
      const rango = document.createRange();
      rango.selectNodeContents(cifra);
      const { left, right, bottom } = rango.getBoundingClientRect();
      return { left, right, bottom };
    });

/**
 * Cada tipo, cargando, sin datos y con error: el estado lo dibuja el visor con el catálogo de
 * estados (ADR 0161) y el widget no aparece. Los demás widgets de la página no se enteran.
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
      // Ninguna cifra ni dibujo de indicador en una celda que no tiene datos.
      await expect(caja.locator("[data-direction], meter, dl, [data-figure]")).toHaveCount(0);
    }
  }
}

/**
 * El nombre de 60 letras de la fila se lee entero: no desborda su caja (cortado con puntos
 * suspensivos, el texto entero mide más que lo que se ve) y, como no cabe en un renglón, se parte
 * en más de uno.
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
