/**
 * What is common to the walkthroughs of the composition and relation widgets (task 15 of F2, ADR
 * 0193 and 0204): a sales dataset by zone, channel and store, a page with the donut, the treemap,
 * the 100 % bars, the scatter and the heatmap, and the data route replaced in the browser as in
 * `tablas.ts`: that response sets the numbers and they are all made up. The walkthrough is the same
 * on desktop and on a phone; each says what else it measures.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { plainColumn } from "@mixto/core";
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { MODE_COOKIE } from "../src/lib/mode";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente, type Fuente } from "./fuente";
import { seTocan, type Caja as Tinta } from "./graficos-textos";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { paintedStretches } from "./painted-parts";
import { celda, crearPagina } from "./visor";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "composicion_prueba", clave: "clave-inventada-de-composicion-1" };

const COLUMNAS = [
  ["zona", "text"],
  ["canal", "text"],
  ["tienda", "text"],
  ["visitas", "integer"],
  ["venta", "integer"],
] as const;

/** The installation and a published sales dataset by zone, channel and store. */
async function prepararComposicion(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  await crearFuente(FUENTE, {
    ventas:
      "select (array['Norte','Sur'])[1 + n % 2] as zona, (array['Tienda','Web','Teléfono'])[1 + n % 3] as canal, 'Tienda ' || n as tienda, 10 * n as visitas, 100 * n as venta from generate_series(1, 6) as n",
  });
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas de composición");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas por zona" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select zona, canal, tienda, visitas, venta from ventas",
      definition: {
        parameters: [],
        columns: COLUMNAS.map(([nombre, tipo]) => plainColumn(nombre, tipo)),
        references: [],
        summaryOf: null,
      },
      expectedRevision: 1,
    },
  });
  expect(borrador.status(), await borrador.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
  return id;
}

type Caja = { x: number; y: number; w: number; h: number };
const caja = (x: number, y: number, w: number, h: number): Caja => ({ x, y, w, h });
const suma = (name: string, field: string) => ({ name, agg: "sum", field }) as const;

const widget = (
  id: string,
  type: string,
  title: string,
  options: object,
  data: object,
  escritorio: Caja,
  telefono: Caja,
) => ({
  id,
  type,
  typeVersion: 1,
  title,
  layout: { phone: telefono, tablet: escritorio, desktop: escritorio },
  options,
  data: { dataset: "ventas", params: {}, ...data },
});

const VENTA = [suma("venta", "venta")];

/** The titles of the cells and the name of each chart for whoever does not see it (es). */
export const COMPOSICION = {
  dona: { titulo: "Venta por canal", figura: "Las partes de un total" },
  arbol: { titulo: "Venta por zona y canal", figura: "Las partes de un total, en rectángulos" },
  barras: { titulo: "Mezcla de canales", figura: "La parte de cada una en cada barra" },
  // Its columns have no label: the name of the source is never shown (ADR 0193).
  puntos: {
    titulo: "Visitas y venta por tienda",
    figura: /^Eje horizontal y Eje vertical: 4 puntos/,
  },
  calor: { titulo: "Cruce de zona y canal", figura: "Una medida en el cruce de dos dimensiones" },
  // A line set by hand outside the points: the axis stretches to it.
  linea: {
    titulo: "Visitas con meta de 55",
    figura: /^Eje horizontal y Eje vertical: 4 puntos/,
  },
  // Long labels and amounts: the scale does not step on them and says its ends with the format.
  largo: {
    titulo: "Cruce con nombres largos",
    figura: "Una medida en el cruce de dos dimensiones",
  },
} as const;

/** The five, with their recommended sizes: two by two on desktop, full width on a phone. */
const WIDGETS_COMPOSICION = [
  widget(
    "dona",
    "donut",
    COMPOSICION.dona.titulo,
    {},
    {
      shape: { groupBy: ["canal"], measures: VENTA },
      slots: { category: ["canal"], value: ["venta"] },
    },
    caja(0, 0, 6, 4),
    caja(0, 0, 12, 4),
  ),
  widget(
    "arbol",
    "treemap",
    COMPOSICION.arbol.titulo,
    { labels: "share" },
    {
      shape: { groupBy: ["zona", "canal"], measures: VENTA },
      slots: { category: ["zona", "canal"], value: ["venta"] },
    },
    caja(6, 0, 6, 4),
    caja(0, 4, 12, 4),
  ),
  widget(
    "barras",
    "percent-bars",
    COMPOSICION.barras.titulo,
    {},
    {
      shape: { groupBy: ["zona", "canal"], measures: VENTA },
      slots: { category: ["zona"], series: ["canal"], values: ["venta"] },
    },
    caja(0, 4, 6, 4),
    caja(0, 8, 12, 4),
  ),
  widget(
    "puntos",
    "scatter",
    COMPOSICION.puntos.titulo,
    { topRight: "Estrellas" },
    {
      shape: {
        groupBy: ["tienda", "zona"],
        measures: [suma("visitas", "visitas"), suma("venta", "venta")],
      },
      slots: { x: ["visitas"], y: ["venta"], label: ["tienda"], group: ["zona"] },
    },
    caja(6, 4, 6, 4),
    caja(0, 12, 12, 4),
  ),
  widget(
    "calor",
    "heatmap",
    COMPOSICION.calor.titulo,
    {},
    {
      shape: { groupBy: ["canal", "zona"], measures: VENTA },
      slots: { x: ["canal"], y: ["zona"], value: ["venta"] },
    },
    caja(0, 8, 12, 4),
    caja(0, 16, 12, 4),
  ),
  widget(
    "linea",
    "scatter",
    COMPOSICION.linea.titulo,
    { xLine: "value", xValue: 55 },
    {
      shape: {
        groupBy: ["tienda", "zona"],
        measures: [suma("visitas", "visitas"), suma("venta", "venta")],
      },
      slots: { x: ["visitas"], y: ["venta"], label: ["tienda"], group: ["zona"] },
    },
    caja(0, 12, 6, 4),
    caja(0, 20, 12, 4),
  ),
  widget(
    "largo",
    "heatmap",
    COMPOSICION.largo.titulo,
    { format: "currency", showValues: true },
    {
      shape: { groupBy: ["canal", "zona"], measures: VENTA },
      slots: { x: ["canal"], y: ["zona"], value: ["venta"] },
    },
    caja(6, 12, 6, 4),
    caja(0, 24, 12, 4),
  ),
];

/** The variables the page writes from a click on a point (ADR 0195 and 0205). */
const VARIABLES_CLIC = {
  canal: { type: "choice", label: "Canal", default: null },
  zona: { type: "choice", label: "Zona", default: null },
  tienda: { type: "choice", label: "Tienda", default: null },
} as const;

const desdeElPunto = (variable: keyof typeof VARIABLES_CLIC) => [
  { on: "select", action: "set_variable", variable, from: { kind: "point", field: variable } },
];

/** Four of the five, the same as those above, with cross selection from their drawing. */
const WIDGETS_CLIC = WIDGETS_COMPOSICION.filter((uno) =>
  ["dona", "calor", "puntos", "barras"].includes(uno.id),
).map((uno) => ({
  ...uno,
  interactions: desdeElPunto(uno.id === "dona" ? "canal" : uno.id === "puntos" ? "tienda" : "zona"),
}));

/** Replaces `fetch` only for the data route and responds what the shape engine will deliver. */
async function fuenteDeComposicion(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/\/pages\/[0-9a-f-]+\/data$/.test(url)) return original(input, init);
      const pedido = JSON.parse(String(init?.body)) as { widgets: string[] };
      const dimension = (name: string) => ({ name, type: "text", role: "dimension" });
      const medida = (name: string) => ({ name, type: "integer", role: "measure" });
      const forma = (columns: object[], rows: unknown[][], slots: Record<string, string[]>) => ({
        columns,
        rows,
        slots,
        restRow: null,
        rowsBeforeLimit: rows.length,
        truncated: false,
      });
      // Zone, channel and sale: Norte adds up to 900 and Sur 300, 1200 in total.
      const cruce = [
        ["Norte", "Tienda", 600],
        ["Norte", "Web", 300],
        ["Sur", "Tienda", 200],
        ["Sur", "Web", 100],
      ];
      const zonaCanal = [dimension("zona"), dimension("canal"), medida("venta")];
      const partes: Record<string, object> = {
        dona: forma(
          [dimension("canal"), medida("venta")],
          [
            ["Tienda", 800],
            ["Web", 400],
          ],
          { category: ["canal"], value: ["venta"] },
        ),
        arbol: forma(zonaCanal, cruce, { category: ["zona", "canal"], value: ["venta"] }),
        barras: forma(zonaCanal, cruce, {
          category: ["zona"],
          series: ["canal"],
          values: ["venta"],
        }),
        // Averages: 25 visits and 250 of sales. Two stores top right.
        puntos: forma(
          [dimension("tienda"), dimension("zona"), medida("visitas"), medida("venta")],
          [
            ["Centro", "Norte", 40, 400],
            ["Puerto", "Norte", 30, 300],
            ["Plaza", "Sur", 10, 100],
            ["Mercado", "Sur", 20, 200],
          ],
          { x: ["visitas"], y: ["venta"], label: ["tienda"], group: ["zona"] },
        ),
        calor: forma(zonaCanal, cruce, { x: ["canal"], y: ["zona"], value: ["venta"] }),
        linea: forma(
          [dimension("tienda"), dimension("zona"), medida("visitas"), medida("venta")],
          [
            ["Centro", "Norte", 40, 400],
            ["Puerto", "Norte", 30, 300],
            ["Plaza", "Sur", 10, 100],
            ["Mercado", "Sur", 20, 200],
          ],
          { x: ["visitas"], y: ["venta"], label: ["tienda"], group: ["zona"] },
        ),
        // The ends of the scale: 9800 and 310.000.
        largo: forma(
          zonaCanal,
          [
            ["Zona norte del país", "Venta en tienda física del centro", 310000],
            ["Zona norte del país", "Pedidos por la web con despacho a domicilio", 125000],
            ["Zona sur y austral", "Venta en tienda física del centro", 48000],
            ["Zona sur y austral", "Pedidos por la web con despacho a domicilio", 9800],
          ],
          { x: ["canal"], y: ["zona"], value: ["venta"] },
        ),
      };
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const id of pedido.widgets) {
            const main = partes[id];
            if (!main) continue;
            const parte = { widget: id, status: "ok", data: { main, extra: {} } };
            controller.enqueue(encoder.encode(`${JSON.stringify(parte)}\n`));
          }
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    };
  });
}

/**
 * The scale of a heat map, measured on the page: a bar with an end written on each side, in its same
 * band, and nothing over it. No name of the map goes over another.
 */
async function escalaLegible(page: Page, titulo: string, puntas: [RegExp, RegExp]) {
  const mapa = celda(page, titulo);
  await mapa.scrollIntoViewIfNeeded();
  const escala = mapa.locator("[data-heat-scale]");
  await expect(escala).toHaveCount(1);
  const [menor, mayor] = [escala.locator("span").first(), escala.locator("span").last()];
  await expect(menor).toHaveText(puntas[0]);
  await expect(mayor).toHaveText(puntas[1]);
  const cajaDe = async (uno: Locator): Promise<Tinta> => {
    const caja = await uno.boundingBox();
    if (!caja) throw new Error(`${titulo}: la escala no se ve`);
    return {
      izquierda: caja.x,
      arriba: caja.y,
      derecha: caja.x + caja.width,
      abajo: caja.y + caja.height,
    };
  };
  const barra = await cajaDe(escala.locator("svg"));
  const centro = (barra.arriba + barra.abajo) / 2;
  const puntasEnPagina = [await cajaDe(menor), await cajaDe(mayor)] as const;
  for (const punta of puntasEnPagina) {
    expect(punta.arriba).toBeLessThanOrEqual(centro);
    expect(punta.abajo).toBeGreaterThanOrEqual(centro);
  }
  expect(puntasEnPagina[0].derecha, "la punta menor, a la izquierda").toBeLessThanOrEqual(
    barra.izquierda,
  );
  expect(puntasEnPagina[1].izquierda, "la punta mayor, a la derecha").toBeGreaterThanOrEqual(
    barra.derecha,
  );
  const mapaEnPagina = await cajaDe(mapa.locator("[data-heat-map]"));
  expect(seTocan(mapaEnPagina, barra), "el mapa sobre la escala").toBe(false);
  // What is measured is the writing, not its cell: two cells of a table never overlap.
  const nombres = await mapa.locator("[data-heat-map] th").evaluateAll((todos) =>
    todos.flatMap((uno) => {
      const escrito = uno.querySelector("[aria-hidden]") ?? uno;
      const medida = document.createRange();
      medida.selectNodeContents(escrito);
      const { left, top, right, bottom } = medida.getBoundingClientRect();
      // What does not fit in its cell is cut by it.
      const corte = escrito.getBoundingClientRect();
      const derecha = Math.min(right, Math.max(corte.right, left));
      return derecha > left ? [{ izquierda: left, arriba: top, derecha, abajo: bottom }] : [];
    }),
  );
  expect(nombres.length).toBeGreaterThan(3);
  const pisados = nombres.filter((una, i) =>
    nombres.slice(i + 1).some((otra) => seTocan(una, otra)),
  );
  expect(pisados, "nombres que se pisan").toEqual([]);
}

/** Where each one of these is on the page. */
const cajasDe = (todos: Locator): Promise<Tinta[]> =>
  todos.evaluateAll((unos) =>
    unos.map((uno) => {
      const { left, top, right, bottom } = uno.getBoundingClientRect();
      return { izquierda: left, arriba: top, derecha: right, abajo: bottom };
    }),
  );

/** The points of a scatter, once they are all in sight. */
async function puntosDe(page: Page, titulo: string): Promise<Tinta[]> {
  const lugar = celda(page, titulo);
  await lugar.scrollIntoViewIfNeeded();
  const puntos = lugar.locator("[data-scatter-point]");
  await expect(puntos).toHaveCount(4);
  return cajasDe(puntos);
}

/** No point of the scatter lies on a text, and no text on another: not even the axis figures. */
async function puntosConAire(page: Page, titulo: string): Promise<void> {
  const puntos = await puntosDe(page, titulo);
  const escritos = celda(page, titulo).locator("[data-scatter-plot] text");
  const textosDeAhi = await escritos.allTextContents();
  const cajas = await cajasDe(escritos);
  const bajo = textosDeAhi.filter((_, i) => puntos.some((p) => cajas[i] && seTocan(cajas[i], p)));
  expect(bajo, "textos bajo un punto").toEqual([]);
  const pisados = textosDeAhi.filter((_, i) =>
    cajas.some((otra, j) => j > i && cajas[i] && seTocan(cajas[i], otra)),
  );
  expect(pisados, "textos que se pisan").toEqual([]);
}

/**
 * Which widgets go to each folder of `docs/brand/widgets/`, with the key of their accessible name.
 */
const CARPETAS = {
  composicion: [
    ["dona", COMPOSICION.dona.titulo, "donut"],
    ["arbol", COMPOSICION.arbol.titulo, "treemap"],
    ["barras", COMPOSICION.barras.titulo, "percentBars"],
  ],
  relacion: [
    ["puntos", COMPOSICION.puntos.titulo, "scatter"],
    ["calor", COMPOSICION.calor.titulo, "heatmap"],
    ["puntos-linea", COMPOSICION.linea.titulo, "scatter"],
    ["calor-largo", COMPOSICION.largo.titulo, "heatmap"],
  ],
} as const;

/**
 * The captures of `docs/brand/widgets/composicion/` and `relacion/`, if the brand folder is asked
 * for (`CAPTURAS_DEL_VISOR`, that of `docs/brand/widgets`): each cell, in Spanish and English,
 * light and dark. With the window as tall as the page, the frame's fixed bars do not cover the
 * cells.
 */
async function capturar(page: Page): Promise<void> {
  const raiz = process.env.CAPTURAS_DEL_VISOR;
  if (!raiz) return;
  const ventana = page.viewportSize() ?? { width: 1280, height: 720 };
  const aparato = ventana.width < 768 ? "telefono" : "escritorio";
  const url = page.url();
  // Without motion: the capture is the finished drawing, not a frame of the entry animation.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const idioma of ["es", "en"] as const) {
    for (const modo of ["light", "dark"] as const) {
      await page.context().addCookies([
        { name: cookieName(LOCALE_COOKIE, false), value: idioma, url },
        { name: cookieName(MODE_COOKIE, false), value: modo, url },
      ]);
      await page.goto(url);
      for (const lista of Object.values(CARPETAS)) {
        for (const [, titulo, clave] of lista) {
          // As in the walkthrough: a cell is drawn when it is seen.
          await celda(page, titulo).scrollIntoViewIfNeeded();
          if (clave === "donut") await expect(celda(page, titulo)).toContainText("1200");
          else if (clave === "percentBars")
            await expect(celda(page, titulo).getByRole("table")).toBeVisible();
          else if (clave === "treemap")
            await expect(celda(page, titulo).locator("[data-map]")).toBeVisible();
          else if (clave === "heatmap")
            await expect(celda(page, titulo).locator("[data-heat-map]")).toBeVisible();
          else await puntosDe(page, titulo);
        }
      }
      const total = await page.evaluate(() => document.documentElement.scrollHeight);
      // The widths are written, those of each `.spec.ts`: that way `scripts/check-page-walks.mjs`
      // reads them.
      if (aparato === "telefono") await page.setViewportSize({ width: 390, height: total });
      else await page.setViewportSize({ width: 1280, height: total });
      for (const [carpeta, lista] of Object.entries(CARPETAS)) {
        mkdirSync(path.join(raiz, carpeta), { recursive: true });
        for (const [id, titulo] of lista) {
          const archivo = `${id}-${aparato}-${modo}-${idioma}.png`;
          await celda(page, titulo).screenshot({ path: path.join(raiz, carpeta, archivo) });
        }
      }
      if (aparato === "telefono")
        await page.setViewportSize({ width: 390, height: ventana.height });
      else await page.setViewportSize({ width: 1280, height: ventana.height });
    }
  }
}

/** The value of a variable in the page address. */
const variableEn = (page: Page, nombre: string) =>
  new URL(page.url()).searchParams.get(`v.${nombre}`);

const centroDe = (caja: Tinta) => ({
  x: (caja.izquierda + caja.derecha) / 2,
  y: (caja.arriba + caja.abajo) / 2,
});

export function recorridoDeComposicion(donde: string, medir: (page: Page) => Promise<void>): void {
  // The source is not left in the shared Postgres: a walkthrough that looks at the whole database
  // (the connections one) has no reason to run into it.
  test.afterAll(async () => {
    await borrarFuente(FUENTE);
  });
  test(`composición y relación${donde}: un clic en un punto cambia la variable de la página`, async ({
    page,
  }) => {
    const dataset = await prepararComposicion(page);
    await crearPagina(page, dataset, "composicion-clic", WIDGETS_CLIC, true, VARIABLES_CLIC);
    await fuenteDeComposicion(page);
    await page.goto(`/w/${ESPACIO.direccion}/p/composicion-clic`);

    // The donut: Tienda is 800 of 1200 and starts at the top, to the right; the right side of it is
    // theirs. The click writes the channel of its row.
    const dona = celda(page, COMPOSICION.dona.titulo).getByRole("img", {
      name: COMPOSICION.dona.figura,
    });
    // Before it has finished opening it does not say where each part is.
    await expect(dona.locator("mask")).toHaveCount(0);
    const { width, height } = (await dona.boundingBox()) ?? { width: 0, height: 0 };
    const radio = Math.min(width, height) / 2;
    await dona.click({ position: { x: width / 2 + 0.7 * radio, y: height / 2 } });
    await expect.poll(() => variableEn(page, "canal")).toBe("Tienda");

    // The heat map: the cell at the crossing of the «Web» name and the «Sur» name is the Sur·Web
    // row, and the click writes its zone.
    const calor = celda(page, COMPOSICION.calor.titulo);
    await calor.scrollIntoViewIfNeeded();
    const columna = await calor.getByRole("columnheader", { name: "Web" }).boundingBox();
    const fila = await calor.getByRole("rowheader", { name: "Sur" }).boundingBox();
    if (!columna || !fila) throw new Error("el mapa no dice Web ni Sur");
    await page.mouse.click(columna.x + columna.width / 2, fila.y + fila.height / 2);
    await expect.poll(() => variableEn(page, "zona")).toBe("Sur");
    // What was chosen before stays: each widget writes only its variable.
    expect(variableEn(page, "canal")).toBe("Tienda");

    // The 100 % bars (lying down, as they were made): the bar of Norte starts with Tienda, in a single
    // row. The click writes Norte in the zone, instead of Sur.
    const barras = celda(page, COMPOSICION.barras.titulo);
    await barras.scrollIntoViewIfNeeded();
    const norte = barras.getByRole("row", { name: /Norte/ }).getByRole("img");
    const alto = (await norte.boundingBox())?.height ?? 0;
    await norte.click({ position: { x: 12, y: alto / 2 } });
    await expect.poll(() => variableEn(page, "zona")).toBe("Norte");

    // The scatter: the rightmost point is Centro (40 visits), and the click writes its store.
    const puntos = await puntosDe(page, COMPOSICION.puntos.titulo);
    const derecha = puntos.sort((a, b) => b.derecha - a.derecha)[0];
    if (!derecha) throw new Error("la dispersión no tiene puntos");
    await page.mouse.click(centroDe(derecha).x, centroDe(derecha).y);
    await expect.poll(() => variableEn(page, "tienda")).toBe("Centro");
    expect(variableEn(page, "zona")).toBe("Norte");
    expect(variableEn(page, "canal")).toBe("Tienda");
  });

  test(`composición y relación${donde}: los cinco se dibujan con sus números y dicen lo que leen`, async ({
    page,
  }) => {
    // It measures where things end up, not how they arrive (ADR 0305).
    await page.emulateMedia({ reducedMotion: "reduce" });
    const dataset = await prepararComposicion(page);
    await crearPagina(page, dataset, "composicion", WIDGETS_COMPOSICION);
    await fuenteDeComposicion(page);
    await page.goto(`/w/${ESPACIO.direccion}/p/composicion`);

    // The donut: the total in its middle and each part with its value and its share of the total.
    const dona = celda(page, COMPOSICION.dona.titulo);
    await expect(dona.getByRole("img", { name: COMPOSICION.dona.figura })).toBeVisible();
    await expect(dona.getByRole("table", { name: COMPOSICION.dona.figura })).toBeVisible();
    await expect(dona).toContainText("1200");
    await expect(dona).toContainText("Total");
    await expect(dona).toContainText("66,7 %");
    const aro = dona.getByRole("img", { name: COMPOSICION.dona.figura });
    await expect.poll(() => paintedStretches(aro)).toEqual({ drawn: 2, painted: 2 });

    // The tree says the share of the total in each rectangle, not the value (ADR 0204).
    const arbol = celda(page, COMPOSICION.arbol.titulo);
    await arbol.scrollIntoViewIfNeeded();
    const mapa = arbol.getByRole("group", { name: COMPOSICION.arbol.figura });
    await expect(mapa).toBeVisible();
    await expect(mapa).toContainText("Norte");
    await expect(mapa).toContainText(/50,0\s%/);
    await expect(mapa).not.toContainText("600");
    await expect.poll(() => paintedStretches(mapa)).toEqual({ drawn: 4, painted: 4 });
    // A title goes closer to what is inside it, and back to where it was, also with the keyboard.
    const norte = mapa.getByRole("button", { name: "Dentro de Norte" });
    await norte.press("Enter");
    const volver = mapa.getByRole("button", { name: es.widgets.treemap.back });
    await expect(volver).toBeFocused();
    await expect(mapa.locator('[data-outline="focus"]')).toBeVisible();
    await expect(mapa.getByRole("button", { name: /^Tienda, Norte/ })).toBeVisible();
    await expect(mapa.getByRole("button", { name: /Sur/ })).toHaveCount(0);
    await volver.press("Enter");
    await expect(norte).toBeFocused();

    const barras = celda(page, COMPOSICION.barras.titulo);
    await barras.scrollIntoViewIfNeeded();
    const mezcla = barras.getByRole("table", { name: COMPOSICION.barras.figura });
    await expect(mezcla).toBeVisible();
    // Each bar says what it is made of, also for whoever does not see it.
    await expect(mezcla.getByRole("row", { name: /Norte/ }).getByRole("img")).toHaveAttribute(
      "aria-label",
      /Tienda 66,7\s%.*Web 33,3\s%/,
    );

    // The scatter: the quadrants, the one that has a name with its own, and the count of each.
    const puntos = celda(page, COMPOSICION.puntos.titulo);
    await puntos.scrollIntoViewIfNeeded();
    await expect(puntos.getByRole("button", { name: COMPOSICION.puntos.figura })).toBeVisible();
    const esquina = (pieza: Locator, cual: string) =>
      pieza.locator(`[data-scatter-corner=${cual}]`);
    await expect(esquina(puntos, "topRight")).toHaveText(/^Estrellas\s*2$/);
    await expect(esquina(puntos, "bottomLeft")).toHaveText("2 puntos");

    const calor = celda(page, COMPOSICION.calor.titulo);
    await calor.scrollIntoViewIfNeeded();
    const cruce = calor.getByRole("table", { name: COMPOSICION.calor.figura });
    await expect(cruce).toBeVisible();
    // The first row that arrives is the first one seen, and each figure is under its column.
    await expect(cruce.getByRole("row").nth(1)).toContainText(/Norte.*600.*300/);
    // The scale says its ends (100 and 600) and does not step on the column labels.
    await escalaLegible(page, COMPOSICION.calor.titulo, [/^100$/, /^600$/]);

    // Not with long labels either, and its ends carry the column format (amounts).
    await escalaLegible(page, COMPOSICION.largo.titulo, [/^9\.?800\s\D+$/, /^310\.000\s\D+$/]);

    // No point on the axis figures: the axis leaves air around the data.
    await puntosConAire(page, COMPOSICION.puntos.titulo);

    // A line set by hand outside the points (55, with the points from 10 to 40): the axis stretches
    // to it, with air after it, and the count speaks of it.
    await puntosConAire(page, COMPOSICION.linea.titulo);
    const conLinea = celda(page, COMPOSICION.linea.titulo);
    // The line that stands up is the first one of the two: its place is where it starts.
    const trazo = await conLinea.locator("[data-scatter-cut]").getAttribute("d");
    const [dibujo] = await cajasDe(conLinea.locator("[data-scatter-plot]"));
    const ultimo = Math.max(
      ...(await puntosDe(page, COMPOSICION.linea.titulo)).map(({ derecha }) => derecha),
    );
    if (!dibujo) throw new Error("la dispersión con la línea de 55 no se ve");
    const corte = dibujo.izquierda + Number(/^M([\d.]+) /.exec(trazo ?? "")?.[1]);
    expect(corte).toBeGreaterThan(ultimo);
    expect(corte).toBeLessThan(dibujo.derecha);
    await expect(esquina(conLinea, "topRight")).toHaveText("0 puntos");

    await medir(page);
    await capturar(page);
  });
}
