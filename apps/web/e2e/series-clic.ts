/**
 * The click on a point and on a category of a series chart (ADR 0205), end to end: the layer
 * delivers the click, `WidgetChart` passes it to the widget through React, the widget emits
 * `select` with the row and, over a point, the field of its series, and the viewer writes the page
 * variable (ADR 0195). It is looked at in the address (`v.<variable>`), which is where the viewer
 * keeps what was chosen.
 *
 * The canvas has no elements to touch: each bar and each category is located by reading its pixels
 * (what has color is a series; the grid lines are gray). Everything is measured before touching,
 * with the tooltip closed, so that its drawing is not counted as a series.
 */
import type { Locator } from "@playwright/test";
import { expect, type Page } from "./fixtures";
import { ESPACIO } from "./helpers";
import { celda } from "./series";
import { crearPagina } from "./visor";

/** The region (from a cell), the metric (from the series field) and the day (from a cell). */
const VARIABLES = {
  region: { type: "choice", label: "Región", default: null },
  metrica: {
    type: "field",
    label: "Métrica",
    default: "venta",
    choices: [
      { field: "venta", label: "Venta" },
      { field: "costo", label: "Costo" },
      { field: "margen", label: "Margen" },
    ],
  },
  dia: { type: "date", label: "Día", default: null },
};

const TITULOS = {
  barras: "Elegir región",
  linea: "Elegir día",
  combinado: "Elegir día y medida",
} as const;

type Caja = { x: number; y: number; w: number; h: number };
const suma = (name: string, field: string) => ({ name, agg: "sum", field }) as const;
const POR_DIA = { groupBy: ["dia"], sort: [{ field: "dia", direction: "asc" }] };
const desdeCelda = (variable: string, field: string) => ({
  on: "select",
  action: "set_variable",
  variable,
  from: { kind: "point", field },
});
/** Without `from`: writes the event value, the field of the touched series. */
const conValor = (variable: string) => ({ on: "select", action: "set_variable", variable });

const widget = (
  id: string,
  type: string,
  title: string,
  options: object,
  data: object,
  interactions: readonly object[],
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
  interactions,
});

const WIDGETS = [
  widget(
    "barras",
    "bar-chart",
    TITULOS.barras,
    { names: ["Venta", "Costo"] },
    {
      shape: {
        groupBy: ["region"],
        measures: [suma("venta", "venta"), suma("costo", "costo")],
        sort: [{ field: "region", direction: "asc" }],
      },
      slots: { axis: ["region"], values: ["venta", "costo"] },
    },
    [desdeCelda("region", "region"), conValor("metrica")],
    { x: 0, y: 0, w: 6, h: 3 },
    { x: 0, y: 0, w: 12, h: 3 },
  ),
  widget(
    "linea",
    "line-chart",
    TITULOS.linea,
    { names: ["Venta"] },
    {
      shape: { ...POR_DIA, measures: [suma("venta", "venta"), suma("proyeccion", "proyeccion")] },
      slots: { axis: ["dia"], values: ["venta"], projection: ["proyeccion"] },
    },
    [desdeCelda("dia", "dia"), conValor("metrica")],
    { x: 6, y: 0, w: 6, h: 3 },
    { x: 0, y: 3, w: 12, h: 3 },
  ),
  widget(
    "combinado",
    "combo-chart",
    TITULOS.combinado,
    { barNames: ["Venta"], lineNames: ["Margen"] },
    {
      shape: { ...POR_DIA, measures: [suma("venta", "venta"), suma("margen", "margen")] },
      slots: { axis: ["dia"], bars: ["venta"], lines: ["margen"] },
    },
    [desdeCelda("dia", "dia"), conValor("metrica")],
    { x: 0, y: 3, w: 6, h: 3 },
    { x: 0, y: 6, w: 12, h: 3 },
  ),
];

/** What is read from the canvas, in page pixels relative to it. */
interface Lectura {
  /** Where the grid starts and ends: what its gray lines span. */
  readonly grilla: { readonly izquierda: number; readonly derecha: number } | null;
  /** The lowest row with color: the base of the bars. */
  readonly base: number | null;
  /** The stretches with color widthwise, three pixels above the base: each bar. */
  readonly barras: readonly { readonly desde: number; readonly hasta: number }[];
  /** At each asked `x`, the stretches with color from top to bottom. */
  readonly columnas: readonly (readonly { readonly desde: number; readonly hasta: number }[])[];
}

/** Reads the canvas of a cell's chart. */
async function leer(lienzo: Locator, columnas: readonly number[] = []): Promise<Lectura> {
  return lienzo.evaluate((elemento, xs) => {
    if (!(elemento instanceof HTMLCanvasElement)) throw new Error("no es un lienzo");
    const contexto = elemento.getContext("2d");
    if (!contexto) throw new Error("sin contexto");
    const caja = elemento.getBoundingClientRect();
    const escala = elemento.width / caja.width;
    const { data, width, height } = contexto.getImageData(0, 0, elemento.width, elemento.height);
    const en = (x: number, y: number) => (y * width + x) * 4;
    const color = (x: number, y: number) => {
      const i = en(x, y);
      const [r = 0, g = 0, b = 0, a = 0] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      return a > 128 && Math.max(r, g, b) - Math.min(r, g, b) >= 40;
    };
    // The background may come painted on the canvas: a gray line is what departs from it.
    const fondo = [data[en(1, 1)] ?? 0, data[en(1, 1) + 1] ?? 0, data[en(1, 1) + 2] ?? 0];
    const fondoA = data[en(1, 1) + 3] ?? 0;
    const gris = (x: number, y: number) => {
      const i = en(x, y);
      const [r = 0, g = 0, b = 0, a = 0] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      const aparte =
        Math.abs(r - (fondo[0] ?? 0)) +
        Math.abs(g - (fondo[1] ?? 0)) +
        Math.abs(b - (fondo[2] ?? 0));
      return (
        Math.max(r, g, b) - Math.min(r, g, b) < 30 && (fondoA < 60 ? a > 60 : aparte > 24 && a > 60)
      );
    };
    const tramos = (largo: number, mira: (i: number) => boolean) => {
      const lista: { desde: number; hasta: number }[] = [];
      let desde = -1;
      for (let i = 0; i <= largo; i++) {
        const si = i < largo && mira(i);
        if (si && desde < 0) desde = i;
        if (!si && desde >= 0) {
          lista.push({ desde: desde / escala, hasta: (i - 1) / escala });
          desde = -1;
        }
      }
      return lista;
    };
    // The grid: the longest gray line widthwise (those of the value axis cross it whole).
    let grilla: { izquierda: number; derecha: number } | null = null;
    for (let y = 0; y < height; y++) {
      for (const tramo of tramos(width, (x) => gris(x, y))) {
        const largo = tramo.hasta - tramo.desde;
        if (largo > caja.width * 0.5 && largo > (grilla ? grilla.derecha - grilla.izquierda : 0)) {
          grilla = { izquierda: tramo.desde, derecha: tramo.hasta };
        }
      }
    }
    let base: number | null = null;
    for (let y = height - 1; y >= 0 && base === null; y--) {
      for (let x = 0; x < width; x++) {
        if (color(x, y)) {
          base = y;
          break;
        }
      }
    }
    const barras =
      base === null
        ? []
        : tramos(width, (x) => color(x, Math.max(0, base - Math.round(3 * escala))));
    const verticales = xs.map((x) => {
      const columna = Math.min(width - 1, Math.max(0, Math.round(x * escala)));
      return tramos(height, (y) => color(columna, y));
    });
    return { grilla, base: base === null ? null : base / escala, barras, columnas: verticales };
  }, columnas);
}

type Toque = (lienzo: Locator, x: number, y: number) => Promise<void>;

/** On desktop, a mouse click; on the phone, a tap. */
export const conRaton: Toque = async (lienzo, x, y) => {
  await lienzo.hover({ position: { x, y } });
  await lienzo.click({ position: { x, y } });
};
export const conDedo: Toque = (lienzo, x, y) => lienzo.tap({ position: { x, y } });

const variable = (page: Page, nombre: string) =>
  new URL(page.url()).searchParams.get(`v.${nombre}`);

/** Waits for the address to say what the click had to write. */
async function dirige(page: Page, esperado: Record<string, string | null>) {
  for (const [nombre, valor] of Object.entries(esperado)) {
    await expect.poll(() => variable(page, nombre), { message: `v.${nombre}` }).toBe(valor);
  }
}

const lienzoDe = (page: Page, titulo: string) =>
  celda(page, titulo).locator("[data-chart] canvas").first();

/** Waits for a cell's chart to be drawn: an empty canvas has a single color. */
async function dibujado(page: Page, titulo: string): Promise<Locator> {
  const lienzo = lienzoDe(page, titulo);
  await lienzo.scrollIntoViewIfNeeded();
  await expect.poll(async () => (await leer(lienzo)).base).not.toBeNull();
  return lienzo;
}

/** Publishes the page with the three charts that choose. */
export async function publicarClic(page: Page, dataset: string): Promise<void> {
  await crearPagina(page, dataset, "series-clic", WIDGETS, true, VARIABLES);
}

const centro = (tramo: { desde: number; hasta: number }) => (tramo.desde + tramo.hasta) / 2;

/**
 * The walkthrough: on the bars, a click on a point (Norte's cost bar) writes the region of its row
 * and the measure of its series; a click on a category (above Sur's cost bar, where there is no
 * bar) writes only the region. On the line, a day's category writes the day and not the measure,
 * and its point also writes the measure. On the combo, a day's bar writes the day and the sales.
 */
export async function comprobarClic(page: Page, toque: Toque): Promise<void> {
  await page.goto(`/w/${ESPACIO.direccion}/p/series-clic`);
  await page.mouse.move(0, 0);
  // On hydrating, the viewer completes the address with all the variables, also those at their
  // default value (ADR 0178): the region and the day with nothing (`vn`) and the metric on sales.
  // That address is waited for before touching; reading it right as the page opens competes with
  // hydration and gives one thing or another depending on who arrives first.
  await expect
    .poll(() => new URL(page.url()).searchParams.getAll("vn").sort(), { message: "vn" })
    .toEqual(["dia", "region"]);
  await dirige(page, { region: null, metrica: "venta", dia: null });

  // The bars go by region in order (Centro, Norte, Sur), sales and cost in each.
  const barras = await dibujado(page, TITULOS.barras);
  const enBarras = await leer(barras);
  expect(enBarras.barras, JSON.stringify(enBarras)).toHaveLength(6);
  const [, , , costoNorte, , costoSur] = enBarras.barras;
  if (!costoNorte || !costoSur || enBarras.base === null) throw new Error("sin barras");
  const [sobreSur] = (await leer(barras, [centro(costoSur)])).columnas;
  const techoSur = sobreSur?.[0]?.desde;
  if (techoSur === undefined) throw new Error("sin el techo de la barra de Sur");

  await toque(barras, centro(costoNorte), enBarras.base - 10);
  await dirige(page, { region: "Norte", metrica: "costo" });
  // Above the bar, in the gap of its category: the region changes, the measure does not.
  await toque(barras, centro(costoSur), techoSur - 12);
  await dirige(page, { region: "Sur", metrica: "costo" });

  // The line: twelve days, sales up to the 9th and the projection from the 9th. Each day takes an
  // equal stretch of the grid and its point goes in the middle.
  await page.mouse.move(0, 0);
  const linea = await dibujado(page, TITULOS.linea);
  const enLinea = await leer(linea);
  if (!enLinea.grilla) throw new Error(`sin grilla en la línea: ${JSON.stringify(enLinea)}`);
  const { izquierda, derecha } = enLinea.grilla;
  const dia = (n: number) => izquierda + ((derecha - izquierda) * (n + 0.5)) / 12;
  const [enDia3, enDia5] = (await leer(linea, [dia(2), dia(4)])).columnas;
  const punto3 = enDia3?.[0];
  const trazo5 = enDia5?.[0];
  if (!punto3 || !trazo5) throw new Error(`sin la línea: ${JSON.stringify(enLinea)}`);
  // Far from the line, at day 5: the category. The day changes and the measure does not.
  await toque(linea, dia(4), Math.max(4, trazo5.desde - 30));
  await dirige(page, { dia: "2026-03-05", metrica: "costo" });
  // On the point of day 3: the row of its day and the measure of its series.
  await toque(linea, dia(2), centro(punto3));
  await dirige(page, { dia: "2026-03-03", metrica: "venta" });

  // The combo: the sales bars, one per day; that of day 2 writes the day and the sales.
  const combinado = await dibujado(page, TITULOS.combinado);
  // Choosing the chosen region again removes it (ADR 0195, point 2).
  await toque(barras, centro(costoSur), enBarras.base - 10);
  await dirige(page, { region: null, metrica: "costo" });
  const enCombinado = await leer(combinado);
  const [, barraDia2] = enCombinado.barras;
  if (!barraDia2 || enCombinado.base === null) {
    throw new Error(`sin barras en el combinado: ${JSON.stringify(enCombinado)}`);
  }
  await toque(combinado, centro(barraDia2), enCombinado.base - 4);
  await dirige(page, { dia: "2026-03-02", metrica: "venta", region: null });
}
