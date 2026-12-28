/**
 * Lo común de los recorridos de los widgets de series (tarea 14 de F2, ADR 0192): un dataset de
 * ventas por día inventado, una página publicada con la línea, las barras y el combinado en sus
 * tamaños recomendados, y lo que se mira en cada uno. Los datos llegan por la ruta de datos de
 * verdad (tarea 8, ADR 0183): el motor de forma agrupa y suma en la fuente. Todo es inventado.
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
 * Doce días desde el 1 de marzo de 2026, uno por región en rueda (Norte, Sur, Centro). La venta
 * real llega hasta el día 9 (10.000 + 1.200 por día); la proyección, desde el 9 (10.000 + 1.500 por día).
 */
const VENTAS =
  "select date '2026-03-01' + n as dia, (array['Norte', 'Sur', 'Centro'])[1 + n % 3] as region, " +
  "case when n <= 8 then 10000 + 1200 * n end as venta, case when n >= 8 then 10000 + 1500 * n end as proyeccion, " +
  "6000 + 500 * n as costo, 20 + n as margen from generate_series(0, 11) as n";

/** La instalación y un dataset publicado de ventas por día y región. */
export async function prepararSeries(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  await crearFuente(FUENTE, { ventas: VENTAS });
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
 * La página de series, con los tamaños recomendados (seis columnas de doce en escritorio, a lo
 * ancho en teléfono): la línea con su proyección y sus marcas, las barras por región y el
 * combinado de dos ejes.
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

/** Los textos de la app en cada idioma, leídos de las claves: aquí no se copia ninguno. */
async function textos(idioma: "es" | "en") {
  const { default: m } = await import(`../messages/${idioma}.json`, { with: { type: "json" } });
  return m;
}

export const celda = (page: Page, titulo: string) =>
  page.getByRole("region", { name: titulo, exact: true });

/** El resumen que la capa le da al dibujo para un lector de pantalla, con los espacios simples. */
export const resumen = async (page: Page, titulo: string) =>
  (
    (await celda(page, titulo).locator("[data-chart]").first().getAttribute("aria-label")) ?? ""
  ).replace(/\s+/g, " ");

/** Cuántos colores distintos tiene el lienzo: un gráfico dibujado tiene muchos, uno vacío, uno. */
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
 * Los tres gráficos se dibujan con su nombre en el idioma de la pantalla y sus números escritos
 * con el idioma del espacio (`es`): el resumen del dibujo los lleva ya escritos (ADR 0194).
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

  // La línea: la proyección se dice con texto, y la venta del día 9 (19.600) va escrita en `es`.
  const linea = celda(page, "Venta por día");
  await expect(linea.getByText(w.lineChart.projected, { exact: true })).toBeVisible();
  await expect.poll(() => resumen(page, "Venta por día")).toContain("19.600");

  // Las barras: dos series con su leyenda, y la suma por región (Centro: 48.000; costo: 37.000).
  const barras = celda(page, "Venta y costo por región");
  await expect(barras.getByRole("listitem")).toHaveText(["Venta", "Costo"]);
  await expect.poll(() => resumen(page, "Venta y costo por región")).toContain("48.000");
  expect(await resumen(page, "Venta y costo por región")).toContain("37.000");

  // El combinado: las barras y la línea en la leyenda, sin proyección.
  const combinado = celda(page, "Venta y margen por día");
  await expect(combinado.getByRole("listitem")).toHaveText(["Venta", "Margen"]);
  await expect(combinado.getByText(w.comboChart.projected, { exact: true })).toHaveCount(0);
}

/** Guarda una captura en la carpeta que diga `CAPTURAS_DE_SERIES`, si la hay. */
export async function capturar(page: Page, nombre: string): Promise<void> {
  const carpeta = process.env.CAPTURAS_DE_SERIES;
  if (!carpeta) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${carpeta}/${nombre}.png`, fullPage: true });
}
