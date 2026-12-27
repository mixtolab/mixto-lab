/**
 * El clic en un punto y en una categoría de un gráfico de series (ADR 0205), de punta a punta: la
 * capa entrega el clic, `WidgetChart` se lo pasa al widget por React, el widget emite `select` con
 * la fila y, sobre un punto, el campo de su serie, y el visor escribe la variable de la página
 * (ADR 0195). Se mira en la dirección (`v.<variable>`), que es donde el visor guarda lo elegido.
 *
 * El lienzo no tiene elementos que tocar: se ubica cada barra y cada categoría leyendo sus
 * píxeles (lo que tiene color es una serie; las líneas de la grilla son grises). Todo se mide
 * antes de tocar, con el aviso cerrado, para que su dibujo no se cuente como una serie.
 */
import type { Locator } from "@playwright/test";
import { expect, type Page } from "./fixtures";
import { ESPACIO } from "./helpers";
import { celda } from "./series";
import { crearPagina } from "./visor";

/** La región (de una celda), la métrica (del campo de la serie) y el día (de una celda). */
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
/** Sin `from`: escribe el valor del evento, el campo de la serie tocada. */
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

/** Lo que se lee del lienzo, en píxeles de la página relativos a él. */
interface Lectura {
  /** Dónde empieza y termina la grilla: lo que abarcan sus líneas grises. */
  readonly grilla: { readonly izquierda: number; readonly derecha: number } | null;
  /** La fila más baja con color: la base de las barras. */
  readonly base: number | null;
  /** Los tramos con color a lo ancho, tres píxeles sobre la base: cada barra. */
  readonly barras: readonly { readonly desde: number; readonly hasta: number }[];
  /** En cada `x` pedida, los tramos con color de arriba abajo. */
  readonly columnas: readonly (readonly { readonly desde: number; readonly hasta: number }[])[];
}

/** Lee el lienzo del gráfico de una celda. */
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
    // El fondo puede venir pintado en el lienzo: una línea gris es lo que se aparta de él.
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
    // La grilla: la línea gris más larga a lo ancho (las del eje de valores la cruzan entera).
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

/** En escritorio, un clic de ratón; en el teléfono, un toque. */
export const conRaton: Toque = async (lienzo, x, y) => {
  await lienzo.hover({ position: { x, y } });
  await lienzo.click({ position: { x, y } });
};
export const conDedo: Toque = (lienzo, x, y) => lienzo.tap({ position: { x, y } });

const variable = (page: Page, nombre: string) =>
  new URL(page.url()).searchParams.get(`v.${nombre}`);

/** Espera a que la dirección diga lo que el clic tenía que escribir. */
async function dirige(page: Page, esperado: Record<string, string | null>) {
  for (const [nombre, valor] of Object.entries(esperado)) {
    await expect.poll(() => variable(page, nombre), { message: `v.${nombre}` }).toBe(valor);
  }
}

const lienzoDe = (page: Page, titulo: string) =>
  celda(page, titulo).locator("[data-chart] canvas").first();

/** Espera a que el gráfico de una celda esté dibujado: un lienzo vacío tiene un solo color. */
async function dibujado(page: Page, titulo: string): Promise<Locator> {
  const lienzo = lienzoDe(page, titulo);
  await lienzo.scrollIntoViewIfNeeded();
  await expect.poll(async () => (await leer(lienzo)).base).not.toBeNull();
  return lienzo;
}

/** Publica la página con los tres gráficos que eligen. */
export async function publicarClic(page: Page, dataset: string): Promise<void> {
  await crearPagina(page, dataset, "series-clic", WIDGETS, true, VARIABLES);
}

const centro = (tramo: { desde: number; hasta: number }) => (tramo.desde + tramo.hasta) / 2;

/**
 * El recorrido: en las barras, un clic en un punto (la barra del costo de Norte) escribe la región
 * de su fila y la medida de su serie; un clic en una categoría (sobre la barra del costo de Sur,
 * donde no hay barra) escribe solo la región. En la línea, la categoría de un día escribe el día y
 * no la medida, y su punto escribe además la medida. En el combinado, la barra de un día escribe
 * el día y la venta.
 */
export async function comprobarClic(page: Page, toque: Toque): Promise<void> {
  await page.goto(`/w/${ESPACIO.direccion}/p/series-clic`);
  await page.mouse.move(0, 0);
  // Al hidratarse, el visor completa la dirección con todas las variables, también las que están
  // en su valor por defecto (ADR 0178): la región y el día sin nada (`vn`) y la métrica en la
  // venta. Se espera esa dirección antes de tocar; leerla apenas abre la página compite con la
  // hidratación y da una cosa u otra según quién llegue primero.
  await expect
    .poll(() => new URL(page.url()).searchParams.getAll("vn").sort(), { message: "vn" })
    .toEqual(["dia", "region"]);
  await dirige(page, { region: null, metrica: "venta", dia: null });

  // Las barras van por región en orden (Centro, Norte, Sur), venta y costo en cada una.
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
  // Sobre la barra, en el hueco de su categoría: la región cambia, la medida no.
  await toque(barras, centro(costoSur), techoSur - 12);
  await dirige(page, { region: "Sur", metrica: "costo" });

  // La línea: doce días, la venta hasta el 9 y la proyección desde el 9. Cada día ocupa un tramo
  // igual de la grilla y su punto va al medio.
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
  // Lejos de la línea, en el día 5: la categoría. El día cambia y la medida no.
  await toque(linea, dia(4), Math.max(4, trazo5.desde - 30));
  await dirige(page, { dia: "2026-03-05", metrica: "costo" });
  // Sobre el punto del día 3: la fila de su día y la medida de su serie.
  await toque(linea, dia(2), centro(punto3));
  await dirige(page, { dia: "2026-03-03", metrica: "venta" });

  // El combinado: las barras de la venta, una por día; la del día 2 escribe el día y la venta.
  const combinado = await dibujado(page, TITULOS.combinado);
  // Elegir otra vez la región elegida la quita (ADR 0195, punto 2).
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
