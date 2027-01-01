/** What the «Modelos» walkthroughs share, on desktop and on a phone. */

import { plainColumn } from "@mixto/core";
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { DATA } from "./data-place";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { ESPACIO, elegirOpcion } from "./helpers";

const API = `/api/w/${ESPACIO.direccion}`;

export const MODELO = "Comercial";

/** A long description: the panel has to wrap it, not widen. */
export const DESCRIPCION =
  "Lo vendido en el periodo, sumando cada boleta con su descuento ya aplicado y sin contar las " +
  "devoluciones, que se informan aparte para que nadie las reste dos veces al comparar tiendas.";

/** The rows a walkthrough starts from, and what its tables bring. */
const VENTAS =
  "select * from (values (1, 'Centro', 120), (2, 'Bahía', 330)) as v(id, tienda, monto)";
const LOCALES =
  "select * from (values ('Centro', 'Interior'), ('Puerto', 'Costa')) as v(local, zona)";

/** Publishes through the API a dataset with all the columns of a table of the source. */
export async function publicarTabla(
  page: Page,
  conexion: string,
  nombre: string,
  tabla: string,
  columnas: Readonly<Record<string, "integer" | "text">>,
): Promise<void> {
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: nombre },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: `select ${Object.keys(columnas).join(", ")} from ${tabla}`,
      definition: {
        parameters: [],
        columns: Object.entries(columnas).map(([columna, tipo]) => plainColumn(columna, tipo)),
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
}

/** Publishes a table of made-up sales, which is what a model starts from. */
export async function publicarVentas(page: Page, fuente: Fuente): Promise<string> {
  await crearFuente(fuente, { ventas: VENTAS, locales: LOCALES });
  const conexion = await conectarFuente(page.request, fuente, "Ventas inventadas");
  await publicarTabla(page, conexion, "Ventas", "ventas", {
    id: "integer",
    tienda: "text",
    monto: "integer",
  });
  return conexion;
}

/** The table of where each store is: one of those that sold is not in it. */
export const publicarLocales = (page: Page, conexion: string): Promise<void> =>
  publicarTabla(page, conexion, "Locales", "locales", { local: "text", zona: "text" });

const textos = es.models;
export const mapa = (page: Page): Locator =>
  page.getByRole("region", { name: textos.map.label, exact: true });
/** The panel beside the map, by its title. */
export const panel = (page: Page, titulo: string): Locator =>
  page.getByRole("region", { name: titulo, exact: true });
/** What is chosen, tried with its data. */
export const prueba = (page: Page): Locator =>
  page.getByRole("region", { name: textos.map.test, exact: true });

/** Creates an empty model from the place for data, and stays in it. */
export async function crearModelo(page: Page): Promise<void> {
  await page.goto(DATA);
  await page.getByRole("button", { name: textos.create.title, exact: true }).click();
  await page.getByLabel(textos.create.name, { exact: true }).fill(MODELO);
  await page.getByRole("button", { name: textos.create.create }).click();
  await page.waitForURL(/\/models\/[0-9a-f-]+$/);
}

export async function traerTabla(page: Page, nombre: string): Promise<void> {
  const traer = panel(page, textos.map.bring);
  const abrir = page.getByRole("button", { name: textos.map.bring, exact: true }).first();
  // An empty model opens with the panel already there: until one of them is, nothing is known.
  await expect(traer.or(abrir).first()).toBeVisible();
  if (!(await traer.isVisible())) await abrir.click();
  await traer.getByRole("button", { name: nombre }).click();
  await expect(mapa(page).getByRole("article", { name: nombre, exact: true })).toBeVisible();
}

/** Puts the list of tables away: on a phone it covers half of the map. */
export const cerrarTraer = (page: Page): Promise<void> =>
  panel(page, textos.map.bring).getByRole("button", { name: "Cerrar", exact: true }).click();

export async function publicarModelo(page: Page, numero: number): Promise<void> {
  await page.getByRole("button", { name: textos.editor.publish, exact: true }).click();
  const aviso = textos.editor.publishedNow.replace("{number}", String(numero));
  await expect(page.getByText(aviso)).toBeVisible();
}

/** Builds a model with one measure and publishes it, through the screen. */
export async function armarModelo(page: Page): Promise<void> {
  await crearModelo(page);
  await traerTabla(page, "Ventas");
  await cerrarTraer(page);
  await mapa(page).getByRole("button", { name: textos.map.newMeasure }).click();
  const medida = panel(page, textos.map.newMeasure);
  await medida.getByLabel(textos.measures.label, { exact: true }).fill("Venta");
  await medida.getByLabel(textos.measures.description).fill(DESCRIPCION);
  await elegirOpcion(medida.getByLabel(textos.measures.operation), textos.measures.sum);
  await elegirOpcion(medida.getByLabel(textos.measures.column, { exact: true }), "monto");
  await medida.getByRole("button", { name: textos.measures.addThis, exact: true }).click();
  await publicarModelo(page, 1);
}
