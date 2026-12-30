/**
 * Lo común de los recorridos de los widgets de composición y de relación (tarea 15 de F2, ADR
 * 0193 y 0204): un dataset de ventas por zona, canal y tienda, una página con la dona, el árbol de
 * rectángulos, las barras al 100 %, la dispersión y el mapa de calor, y la ruta de datos
 * reemplazada en el navegador como en `tablas.ts`: los números los pone esa respuesta y son todos
 * inventados. El recorrido es el mismo en escritorio y en teléfono; cada uno dice qué más mide.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { plainColumn } from "@mixto/core";
import en from "../messages/en.json" with { type: "json" };
import es from "../messages/es.json" with { type: "json" };
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { MODE_COOKIE } from "../src/lib/mode";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente, type Fuente } from "./fuente";
import {
  anotarDibujo,
  anotarTextos,
  type Dibujo,
  dibujoDe,
  dibujoEnLienzo,
  seTocan,
  type Caja as Tinta,
  textos,
  textosQueSePisan,
} from "./graficos-textos";
import { completarPrimerArranque, ESPACIO } from "./helpers";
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

/** La instalación y un dataset publicado de ventas por zona, canal y tienda. */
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

/** Los títulos de las celdas y el nombre de cada gráfico para quien no lo ve (es). */
export const COMPOSICION = {
  dona: { titulo: "Venta por canal", figura: "Las partes de un total" },
  arbol: { titulo: "Venta por zona y canal", figura: "Las partes de un total, en rectángulos" },
  barras: { titulo: "Mezcla de canales", figura: "La parte de cada serie en cada barra" },
  puntos: { titulo: "Visitas y venta por tienda", figura: "Dos medidas, un punto por fila" },
  calor: { titulo: "Cruce de zona y canal", figura: "Una medida en el cruce de dos dimensiones" },
  // Una línea puesta a mano fuera de los puntos: el eje se estira hasta ella.
  linea: { titulo: "Visitas con meta de 55", figura: "Dos medidas, un punto por fila" },
  // Rótulos largos y montos: la escala no los pisa y dice sus puntas con el formato.
  largo: {
    titulo: "Cruce con nombres largos",
    figura: "Una medida en el cruce de dos dimensiones",
  },
} as const;

/** Las cinco, con sus tamaños recomendados: de a dos en escritorio, a lo ancho en teléfono. */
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

/** Las variables que la página escribe desde un clic en un punto (ADR 0195 y 0205). */
const VARIABLES_CLIC = {
  canal: { type: "choice", label: "Canal", default: null },
  zona: { type: "choice", label: "Zona", default: null },
  tienda: { type: "choice", label: "Tienda", default: null },
} as const;

const desdeElPunto = (variable: keyof typeof VARIABLES_CLIC) => [
  { on: "select", action: "set_variable", variable, from: { kind: "point", field: variable } },
];

/** Cuatro de los cinco, iguales a los de arriba, con la selección cruzada desde su dibujo. */
const WIDGETS_CLIC = WIDGETS_COMPOSICION.filter((uno) =>
  ["dona", "calor", "puntos", "barras"].includes(uno.id),
).map((uno) => ({
  ...uno,
  interactions: desdeElPunto(uno.id === "dona" ? "canal" : uno.id === "puntos" ? "tienda" : "zona"),
}));

/** Reemplaza `fetch` solo para la ruta de datos y responde lo que entregará el motor de forma. */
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
      // Zona, canal y venta: Norte suma 900 y Sur 300, 1200 en total.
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
        // Promedios: 25 visitas y 250 de venta. Dos tiendas arriba a la derecha.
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
        // Las puntas de la escala: 9800 y 310.000.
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

/** Lo pintado en un gráfico, cuando ya pintó algo. */
async function pintado(page: Page, figura: string): Promise<string[]> {
  await expect.poll(async () => (await textos(page, figura)).length).toBeGreaterThan(0);
  return textos(page, figura);
}

/** Lo pintado en una celda, cuando ya tiene lo que se espera de ella. */
async function dibujado(
  page: Page,
  titulo: string,
  listo: (dibujo: Dibujo) => boolean,
): Promise<Dibujo> {
  const lugar = celda(page, titulo);
  await lugar.scrollIntoViewIfNeeded();
  let dibujo: Dibujo = { textos: [], rellenos: [] };
  await expect
    .poll(async () => {
      dibujo = await dibujoDe(lugar);
      return listo(dibujo);
    })
    .toBe(true);
  return dibujo;
}

const area = (caja: Tinta) => (caja.derecha - caja.izquierda) * (caja.abajo - caja.arriba);
const contiene = (fuera: Tinta, dentro: Tinta) =>
  fuera.izquierda <= dentro.izquierda &&
  fuera.arriba <= dentro.arriba &&
  fuera.derecha >= dentro.derecha &&
  fuera.abajo >= dentro.abajo;

/**
 * La escala de un mapa de calor, medida en lo pintado: una barra, con una punta escrita a cada
 * lado en su misma franja, y nada encima: ni un rótulo, ni una cifra, ni una celda.
 */
async function escalaLegible(page: Page, titulo: string, puntas: [RegExp, RegExp]) {
  const dibujo = await dibujado(page, titulo, (d) => d.rellenos.some((r) => r.degradado));
  // La librería pinta la barra en dos capas (lo que está en el rango y su marco): una sola caja.
  const barras = [
    ...new Set(dibujo.rellenos.filter((r) => r.degradado).map((r) => JSON.stringify(r.caja))),
  ];
  expect(barras, "una sola barra de escala").toHaveLength(1);
  const barra = JSON.parse(barras[0] ?? "null") as Tinta;
  const centro = (barra.arriba + barra.abajo) / 2;
  const enFranja = dibujo.textos.filter((t) => t.caja.arriba <= centro && t.caja.abajo >= centro);
  const izquierda = enFranja.filter((t) => t.caja.derecha <= barra.izquierda).map((t) => t.texto);
  const derecha = enFranja.filter((t) => t.caja.izquierda >= barra.derecha).map((t) => t.texto);
  expect(izquierda, "la punta menor, a la izquierda").toEqual([expect.stringMatching(puntas[0])]);
  expect(derecha, "la punta mayor, a la derecha").toEqual([expect.stringMatching(puntas[1])]);
  const sobreLaBarra = dibujo.textos.filter((t) => seTocan(t.caja, barra)).map((t) => t.texto);
  expect(sobreLaBarra, "textos sobre la escala").toEqual([]);
  const celdas = dibujo.rellenos.filter(
    (r) => !r.degradado && area(r.caja) > 0 && !contiene(r.caja, barra) && seTocan(r.caja, barra),
  );
  expect(celdas, "rellenos sobre la escala").toEqual([]);
  expect(textosQueSePisan(dibujo), "textos que se pisan").toEqual([]);
}

/** Los puntos de una dispersión: los rellenos chicos y redondos (la leyenda va en el documento). */
const puntosDe = (dibujo: Dibujo) =>
  dibujo.rellenos.filter((r) => {
    const ancho = r.caja.derecha - r.caja.izquierda;
    const alto = r.caja.abajo - r.caja.arriba;
    return ancho > 0 && ancho < 30 && Math.abs(ancho - alto) < 1;
  });

/** Ningún punto de la dispersión queda sobre un texto pintado: ni las cifras de los ejes. */
async function puntosConAire(page: Page, titulo: string): Promise<Dibujo> {
  const dibujo = await dibujado(page, titulo, (d) => puntosDe(d).length >= 4);
  const pisados = dibujo.textos
    .filter((t) => puntosDe(dibujo).some((p) => seTocan(t.caja, p.caja)))
    .map((t) => t.texto);
  expect(pisados, "textos bajo un punto").toEqual([]);
  expect(textosQueSePisan(dibujo), "textos que se pisan").toEqual([]);
  return dibujo;
}

/** Qué widgets van a cada carpeta de `docs/brand/widgets/`, con la clave de su nombre accesible. */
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
 * Las capturas de `docs/brand/widgets/composicion/` y `relacion/`, si se pide la carpeta de marca
 * (`CAPTURAS_DEL_VISOR`, la de `docs/brand/widgets`): cada celda, en español e inglés, claro y
 * oscuro. Con la ventana del alto de la página, las barras fijas del armazón no tapan las celdas.
 */
async function capturar(page: Page): Promise<void> {
  const raiz = process.env.CAPTURAS_DEL_VISOR;
  if (!raiz) return;
  const ventana = page.viewportSize() ?? { width: 1280, height: 720 };
  const aparato = ventana.width < 768 ? "telefono" : "escritorio";
  const url = page.url();
  // Sin movimiento: la captura es el dibujo terminado, no un cuadro de la animación de entrada.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const idioma of ["es", "en"] as const) {
    for (const modo of ["light", "dark"] as const) {
      await page.context().addCookies([
        { name: cookieName(LOCALE_COOKIE, false), value: idioma, url },
        { name: cookieName(MODE_COOKIE, false), value: modo, url },
      ]);
      await page.goto(url);
      const mensajes = idioma === "es" ? es : en;
      for (const lista of Object.values(CARPETAS)) {
        for (const [, titulo, clave] of lista) {
          // Como en el recorrido: una celda se dibuja cuando se ve.
          await celda(page, titulo).scrollIntoViewIfNeeded();
          // La dona no escribe en el lienzo: su total y su lista son del documento.
          if (clave === "donut") await expect(celda(page, titulo)).toContainText("1200");
          else await pintado(page, mensajes.widgets[clave].label);
        }
      }
      const total = await page.evaluate(() => document.documentElement.scrollHeight);
      // Los anchos van escritos, los de cada `.spec.ts`: así los lee `scripts/check-page-walks.mjs`.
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

/** El valor de una variable en la dirección de la página. */
const variableEn = (page: Page, nombre: string) =>
  new URL(page.url()).searchParams.get(`v.${nombre}`);

/** Lo pintado en el lienzo de una celda, medido desde su esquina, cuando ya tiene lo esperado. */
async function enElLienzo(
  page: Page,
  titulo: string,
  listo: (dibujo: Dibujo) => boolean,
): Promise<Dibujo> {
  const lugar = celda(page, titulo);
  await lugar.scrollIntoViewIfNeeded();
  let dibujo: Dibujo = { textos: [], rellenos: [] };
  await expect
    .poll(async () => {
      dibujo = await dibujoEnLienzo(lugar);
      return listo(dibujo);
    })
    .toBe(true);
  return dibujo;
}

const centroDe = (caja: Tinta) => ({
  x: (caja.izquierda + caja.derecha) / 2,
  y: (caja.arriba + caja.abajo) / 2,
});

/**
 * Un clic en un lugar del lienzo de una celda, medido desde su esquina. Con el ratón de la página
 * y no con `locator.click`: la librería apila más de un lienzo (el de la escala de un mapa de
 * calor va encima), y la persona hace clic en lo que está arriba, como aquí.
 */
async function clicEn(page: Page, titulo: string, lugar: { x: number; y: number }) {
  const lienzo = celda(page, titulo).locator("canvas").first();
  await lienzo.scrollIntoViewIfNeeded();
  const caja = await lienzo.boundingBox();
  if (!caja) throw new Error(`${titulo}: sin lienzo`);
  await page.mouse.click(caja.x + lugar.x, caja.y + lugar.y);
}

export function recorridoDeComposicion(donde: string, medir: (page: Page) => Promise<void>): void {
  // La fuente no queda en el Postgres compartido: un recorrido que mira toda la base (el de
  // conexiones) no tiene por qué encontrarse con ella.
  test.afterAll(async () => {
    await borrarFuente(FUENTE);
  });
  test(`composición y relación${donde}: un clic en un punto cambia la variable de la página`, async ({
    page,
  }) => {
    await anotarDibujo(page);
    const dataset = await prepararComposicion(page);
    await crearPagina(page, dataset, "composicion-clic", WIDGETS_CLIC, true, VARIABLES_CLIC);
    await fuenteDeComposicion(page);
    await page.goto(`/w/${ESPACIO.direccion}/p/composicion-clic`);

    // La dona: Tienda es 800 de 1200 y empieza arriba, a la derecha; el lado derecho del anillo
    // es suyo. El clic escribe el canal de su fila.
    const dona = await enElLienzo(page, COMPOSICION.dona.titulo, (d) => d.rellenos.length > 0);
    expect(dona.rellenos.length).toBeGreaterThan(0);
    const lienzo = await celda(page, COMPOSICION.dona.titulo)
      .locator("canvas")
      .first()
      .boundingBox();
    if (!lienzo) throw new Error("la dona no tiene lienzo");
    const radio = Math.min(lienzo.width, lienzo.height) / 2;
    await clicEn(page, COMPOSICION.dona.titulo, {
      x: lienzo.width / 2 + 0.7 * radio,
      y: lienzo.height / 2,
    });
    await expect.poll(() => variableEn(page, "canal")).toBe("Tienda");

    // El mapa de calor: la celda en el cruce del rótulo «Web» y el rótulo «Sur» es la fila
    // Sur·Web, y el clic escribe su zona.
    const calor = await enElLienzo(page, COMPOSICION.calor.titulo, (d) =>
      ["Web", "Sur"].every((texto) => d.textos.some((t) => t.texto === texto)),
    );
    const rotulo = (dibujo: Dibujo, texto: string) => {
      const caja = dibujo.textos.find((t) => t.texto === texto)?.caja;
      if (!caja) throw new Error(`falta el rótulo ${texto}`);
      return centroDe(caja);
    };
    await clicEn(page, COMPOSICION.calor.titulo, {
      x: rotulo(calor, "Web").x,
      y: rotulo(calor, "Sur").y,
    });
    await expect.poll(() => variableEn(page, "zona")).toBe("Sur");
    // Lo elegido antes sigue: cada widget escribe solo su variable.
    expect(variableEn(page, "canal")).toBe("Tienda");

    // Las barras al 100 % (acostadas, de fábrica): el primer tramo de la barra Norte es
    // Norte·Tienda (una sola fila). El clic escribe Norte en la zona, en lugar de Sur. La sombra
    // del aviso, si ya se pintó, empieza en el mismo borde pero cubre la barra entera: va el más
    // angosto de los que empiezan más a la izquierda (medido en la app).
    const barras = await enElLienzo(page, COMPOSICION.barras.titulo, (d) =>
      d.textos.some((t) => t.texto === "Norte"),
    );
    const norte = rotulo(barras, "Norte").y;
    // Lo que empieza a la derecha del rótulo: el fondo del lienzo, que también es un relleno, no.
    const borde = barras.textos.find((t) => t.texto === "Norte")?.caja.derecha ?? 0;
    const ancho = (caja: Tinta) => caja.derecha - caja.izquierda;
    const tramos = barras.rellenos
      .filter((r) => r.caja.arriba < norte && r.caja.abajo > norte && r.caja.izquierda > borde)
      .filter((r) => ancho(r.caja) > 4 && r.caja.abajo - r.caja.arriba > 4)
      .sort((a, b) => a.caja.izquierda - b.caja.izquierda || ancho(a.caja) - ancho(b.caja));
    const abajo = tramos[0];
    if (!abajo) throw new Error("la barra Norte no tiene tramos");
    await clicEn(page, COMPOSICION.barras.titulo, centroDe(abajo.caja));
    await expect.poll(() => variableEn(page, "zona")).toBe("Norte");

    // La dispersión: el punto de más a la derecha es Centro (40 visitas), y el clic escribe su
    // tienda.
    const puntos = await enElLienzo(
      page,
      COMPOSICION.puntos.titulo,
      (d) => puntosDe(d).length >= 4,
    );
    const derecha = puntosDe(puntos).sort((a, b) => b.caja.derecha - a.caja.derecha)[0];
    if (!derecha) throw new Error("la dispersión no tiene puntos");
    await clicEn(page, COMPOSICION.puntos.titulo, centroDe(derecha.caja));
    await expect.poll(() => variableEn(page, "tienda")).toBe("Centro");
    expect(variableEn(page, "zona")).toBe("Norte");
    expect(variableEn(page, "canal")).toBe("Tienda");
  });

  test(`composición y relación${donde}: los cinco se dibujan con sus números y dicen lo que leen`, async ({
    page,
  }) => {
    // It measures where things end up, not how they arrive (ADR 0305).
    await page.emulateMedia({ reducedMotion: "reduce" });
    await anotarTextos(page);
    await anotarDibujo(page);
    const dataset = await prepararComposicion(page);
    await crearPagina(page, dataset, "composicion", WIDGETS_COMPOSICION);
    await fuenteDeComposicion(page);
    await page.goto(`/w/${ESPACIO.direccion}/p/composicion`);

    // La dona: el total en el hueco y cada parte con su valor y su parte del total.
    const dona = celda(page, COMPOSICION.dona.titulo);
    await expect(dona.getByRole("figure", { name: COMPOSICION.dona.figura })).toBeVisible();
    await expect(dona).toContainText("1200");
    await expect(dona).toContainText("Total");
    await expect(dona).toContainText("66,7 %");

    // El árbol dice la parte del total en cada rectángulo, no el valor (ADR 0204).
    const arbol = celda(page, COMPOSICION.arbol.titulo);
    await arbol.scrollIntoViewIfNeeded();
    await expect(arbol.getByRole("figure", { name: COMPOSICION.arbol.figura })).toBeVisible();
    const delArbol = (await pintado(page, COMPOSICION.arbol.figura)).join("|");
    expect(delArbol).toContain("Norte");
    expect(delArbol).toContain("50,0 %");
    expect(delArbol).not.toContain("600");

    const barras = celda(page, COMPOSICION.barras.titulo);
    await barras.scrollIntoViewIfNeeded();
    await expect(barras.getByRole("figure", { name: COMPOSICION.barras.figura })).toBeVisible();
    expect((await pintado(page, COMPOSICION.barras.figura)).join("|")).toContain("Norte");

    // La dispersión: los cuadrantes, el que tiene nombre con el suyo, y su cuenta debajo.
    const puntos = celda(page, COMPOSICION.puntos.titulo);
    await puntos.scrollIntoViewIfNeeded();
    await expect(puntos.getByRole("figure", { name: COMPOSICION.puntos.figura })).toBeVisible();
    await expect(puntos).toContainText("Estrellas: 2 puntos");
    await expect(puntos).toContainText("Abajo a la izquierda: 2 puntos");
    expect(await pintado(page, COMPOSICION.puntos.figura)).toContain("Estrellas");

    const calor = celda(page, COMPOSICION.calor.titulo);
    await calor.scrollIntoViewIfNeeded();
    await expect(calor.getByRole("figure", { name: COMPOSICION.calor.figura })).toBeVisible();
    expect((await pintado(page, COMPOSICION.calor.figura)).join("|")).toContain("Tienda");
    // La escala dice sus puntas (100 y 600) y no pisa los rótulos de las columnas.
    await escalaLegible(page, COMPOSICION.calor.titulo, [/^100$/, /^600$/]);

    // Con rótulos largos tampoco, y sus puntas llevan el formato de la columna (montos).
    await escalaLegible(page, COMPOSICION.largo.titulo, [/^9\.?800 \D+$/, /^310\.000 \D+$/]);

    // Ningún punto sobre las cifras de los ejes: el eje deja aire alrededor de los datos.
    await puntosConAire(page, COMPOSICION.puntos.titulo);

    // Una línea puesta a mano fuera de los puntos (55, con los puntos de 10 a 40): el eje se
    // estira hasta ella, se pinta su cifra entre las marcas 50 y 60, y la cuenta habla de ella.
    const conLinea = await puntosConAire(page, COMPOSICION.linea.titulo);
    // Las cifras del eje de abajo: las que van en la franja del 60 (el eje vertical también
    // tiene un 50).
    const franja = conLinea.textos.find((t) => t.texto === "60")?.caja.abajo ?? Number.NaN;
    const xDe = (texto: string) => {
      const caja = conLinea.textos.find(
        (t) => t.texto === texto && (texto === "55" || Math.abs(t.caja.abajo - franja) < 2),
      )?.caja;
      return caja ? (caja.izquierda + caja.derecha) / 2 : Number.NaN;
    };
    expect(xDe("55")).toBeGreaterThan(xDe("50"));
    expect(xDe("55")).toBeLessThan(xDe("60"));
    await expect(celda(page, COMPOSICION.linea.titulo)).toContainText(
      "Arriba a la derecha: 0 puntos",
    );

    await medir(page);
    await capturar(page);
  });
}
