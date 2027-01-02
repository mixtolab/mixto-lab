/**
 * What is common to the series widget walkthroughs (task 14 of F2, ADR 0192): a made-up
 * sales-by-day dataset, a published page with the line, the bars and the combo at their recommended
 * sizes, and what is looked at in each. The data arrives through the real data route (task 8, ADR
 * 0183): the shape engine groups and adds at the source. Everything is made up.
 */
import { plainColumn } from "@mixto/core";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "series_prueba", clave: "clave-inventada-de-series-1" };

const COLUMNAS = [
  ["dia", "date"],
  ["region", "text"],
  ["venta", "integer"],
  ["proyeccion", "integer"],
  ["costo", "integer"],
  ["margen", "integer"],
] as const;

/**
 * Twelve days from 1 March 2026, one region per day in rotation (Norte, Sur, Centro). Real sales reach
 * day 9 (10.000 + 1.200 per day); the projection, from the 9th (10.000 + 1.500 per day).
 */
const REGIONES = ["Norte", "Sur", "Centro"] as const;
const ventas = (regiones: readonly string[]) =>
  `select date '2026-03-01' + n as dia, (array[${regiones.map((one) => `'${one}'`).join(", ")}])[1 + n % 3] as region, ` +
  "case when n <= 8 then 10000 + 1200 * n end as venta, case when n >= 8 then 10000 + 1500 * n end as proyeccion, " +
  "6000 + 500 * n as costo, 20 + n as margen from generate_series(0, 11) as n";

/** The installation and a published dataset of sales by day and region, with those names if given. */
export async function prepararSeries(
  page: Page,
  regiones: readonly [string, string, string] = REGIONES,
): Promise<string> {
  await completarPrimerArranque(page);
  await crearFuente(FUENTE, { ventas: ventas(regiones) });
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas de series");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas por día y región" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: `select ${COLUMNAS.map(([nombre]) => nombre).join(", ")} from ventas`,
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
const caja = (x: number, y: number, w: number, h = 3): Caja => ({ x, y, w, h });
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

const POR_DIA = { groupBy: ["dia"], sort: [{ field: "dia", direction: "asc" }] };

/**
 * The series page, with the recommended sizes (six columns of twelve on desktop, full width on a
 * phone): the line with its projection and its marks, the bars by region and the two-axis combo.
 */
export const WIDGETS_SERIES = [
  widget(
    "linea",
    "line-chart",
    "Venta por día",
    {
      names: ["Venta"],
      references: [{ label: "Meta", kind: "value", value: 20000 }],
      periodBands: [{ label: "Feria", from: "2026-03-04", to: "2026-03-06" }],
      annotations: [{ label: "Récord", at: "2026-03-09", series: 0 }],
    },
    {
      shape: { ...POR_DIA, measures: [suma("venta", "venta"), suma("proyeccion", "proyeccion")] },
      slots: { axis: ["dia"], values: ["venta"], projection: ["proyeccion"] },
    },
    caja(0, 0, 6),
    caja(0, 0, 12),
  ),
  widget(
    "barras",
    "bar-chart",
    "Venta y costo por región",
    { names: ["Venta", "Costo"] },
    {
      shape: {
        groupBy: ["region"],
        measures: [suma("venta", "venta"), suma("costo", "costo")],
        sort: [{ field: "region", direction: "asc" }],
      },
      slots: { axis: ["region"], values: ["venta", "costo"] },
    },
    caja(6, 0, 6),
    caja(0, 3, 12),
  ),
  widget(
    "combinado",
    "combo-chart",
    "Venta y margen por día",
    { barNames: ["Venta"], lineNames: ["Margen"] },
    {
      shape: { ...POR_DIA, measures: [suma("venta", "venta"), suma("margen", "margen")] },
      slots: { axis: ["dia"], bars: ["venta"], lines: ["margen"] },
    },
    caja(0, 3, 6),
    caja(0, 6, 12),
  ),
];

/** The app texts in each language, read from the keys: none is copied here. */
async function textos(idioma: "es" | "en") {
  const { default: m } = await import(`../messages/${idioma}.json`, { with: { type: "json" } });
  return m;
}

export const celda = (page: Page, titulo: string) =>
  page.getByRole("region", { name: titulo, exact: true });

/** The summary the layer gives the drawing for a screen reader, with plain spaces. */
export const resumen = async (page: Page, titulo: string) =>
  (
    (await celda(page, titulo).locator("[data-chart]").first().getAttribute("aria-label")) ?? ""
  ).replace(/\s+/g, " ");

/** How many distinct colors the canvas has: a drawn chart has many, an empty one, one. */
export const coloresDelLienzo = (page: Page, titulo: string) =>
  celda(page, titulo)
    .locator("[data-chart] canvas")
    .first()
    .evaluate((lienzo) => {
      if (!(lienzo instanceof HTMLCanvasElement)) return 0;
      const contexto = lienzo.getContext("2d");
      if (!contexto) return 0;
      const { data } = contexto.getImageData(0, 0, lienzo.width, lienzo.height);
      const vistos = new Set<number>();
      for (let i = 0; i < data.length && vistos.size < 50; i += 16) {
        vistos.add(((data[i] ?? 0) << 16) | ((data[i + 1] ?? 0) << 8) | (data[i + 2] ?? 0));
      }
      return vistos.size;
    });

/**
 * The three charts are drawn with their name in the screen language and their numbers written with
 * the workspace language (`es`): the drawing summary carries them already written (ADR 0194).
 */
export async function comprobarSeries(page: Page, idioma: "es" | "en"): Promise<void> {
  const { widgets: w } = await textos(idioma);
  const con = (texto: string, valores: Record<string, string>) =>
    Object.entries(valores).reduce((t, [clave, valor]) => t.replace(`{${clave}}`, valor), texto);

  for (const [titulo, figura] of [
    ["Venta por día", con(w.lineChart.label, { series: "Venta" })],
    ["Venta y costo por región", con(w.barChart.label, { series: "Venta, Costo" })],
    ["Venta y margen por día", con(w.comboChart.label, { series: "Venta, Margen" })],
  ] as const) {
    const caja = celda(page, titulo);
    await caja.scrollIntoViewIfNeeded();
    await expect(caja.getByRole("figure", { name: figura, exact: true })).toBeVisible();
    await expect.poll(() => coloresDelLienzo(page, titulo)).toBeGreaterThan(3);
  }

  // The line: the projection is said with text, and the sale of day 9 (19.600) goes written in
  // `es`.
  const linea = celda(page, "Venta por día");
  await expect(linea.getByText(w.lineChart.projected, { exact: true })).toBeVisible();
  await expect.poll(() => resumen(page, "Venta por día")).toContain("19.600");

  // The bars: two series with their legend, and the sum by region (Centro: 48.000; cost: 37.000).
  const barras = celda(page, "Venta y costo por región");
  await expect(barras.getByRole("listitem")).toHaveText(["Venta", "Costo"]);
  await expect.poll(() => resumen(page, "Venta y costo por región")).toContain("48.000");
  expect(await resumen(page, "Venta y costo por región")).toContain("37.000");

  // The combo: the bars and the line in the legend, without a projection.
  const combinado = celda(page, "Venta y margen por día");
  await expect(combinado.getByRole("listitem")).toHaveText(["Venta", "Margen"]);
  await expect(combinado.getByText(w.comboChart.projected, { exact: true })).toHaveCount(0);
}

/** Saves a capture in the folder `CAPTURAS_DE_SERIES` says, if there is one. */
export async function capturar(page: Page, nombre: string): Promise<void> {
  const carpeta = process.env.CAPTURAS_DE_SERIES;
  if (!carpeta) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${carpeta}/${nombre}.png`, fullPage: true });
}
