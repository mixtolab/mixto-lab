/**
 * What is common to the «por partes» walkthrough, on desktop and on a phone: the real batch data
 * route (task 8 of F2, ADR 0183). A viewer opens a page with two datasets, one of them held at the
 * source by a lock the test holds. The widgets of the fast one are drawn while the slow one is still
 * loading, all in a single request, and the slow one is drawn as soon as the source releases it.
 * There are no waits by time: the barrier is the lock. Everything is made up.
 */
import { plainColumn } from "@mixto/core";
import { closeDatabase, createDatabase } from "@mixto/db";
import type { Browser } from "@playwright/test";
import { sql } from "drizzle-orm";
import { ADMIN_DATABASE_URL } from "./env";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { celda, entrarComoLector, rutaDe, textosDe } from "./visor";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "visor_partes", clave: "clave-inventada-por-partes-1" };
const COLUMNAS = [plainColumn("tienda", "text"), plainColumn("venta", "integer")];

/**
 * Creates and publishes through the API a dataset with the store and the sales of that source
 * table.
 */
export async function publicarDataset(
  page: Page,
  conexion: string,
  nombre: string,
  tabla: string,
): Promise<string> {
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: nombre },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: `select tienda, venta from ${tabla}`,
      definition: { parameters: [], columns: COLUMNAS, references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  expect(borrador.status()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
  return id;
}

/** A test value widget: the sales by store of the dataset it names. */
function porTienda(id: string, title: string, dataset: string, fila: number) {
  const caja = { x: (fila % 2) * 6, y: 0, w: 6, h: 3 };
  return {
    id,
    type: "x-mixto-prueba-valor",
    typeVersion: 1,
    title,
    layout: { phone: { x: 0, y: fila * 3, w: 12, h: 3 }, tablet: caja, desktop: caja },
    options: {},
    data: {
      dataset,
      params: {},
      shape: {
        groupBy: ["tienda"],
        measures: [{ name: "total", agg: "sum", field: "venta" }],
        sort: [{ field: "tienda", direction: "asc" }],
      },
      slots: { values: ["tienda", "total"] },
    },
  };
}

/** Takes the slow table of the source until what it returns is called. */
async function retenerTabla(tabla: string): Promise<() => Promise<void>> {
  const db = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  let soltar = () => {};
  const suelta = new Promise<void>((resolve) => {
    soltar = resolve;
  });
  let tomada = () => {};
  const yaTomada = new Promise<void>((resolve) => {
    tomada = resolve;
  });
  const transaccion = db.transaction(async (tx) => {
    await tx.execute(
      sql`lock table ${sql.identifier(FUENTE.nombre)}.${sql.identifier(tabla)} in access exclusive mode`,
    );
    tomada();
    await suelta;
  });
  // If the transaction fails before taking the lock, the test does not wait forever.
  await Promise.race([yaTomada, transaccion]);
  return async () => {
    soltar();
    await transaccion;
    await closeDatabase(db);
  };
}

/** The whole walkthrough, with the window given for the viewer. */
export async function recorrerPorPartes(
  page: Page,
  browser: Browser,
  viewport: { width: number; height: number },
): Promise<void> {
  await completarPrimerArranque(page);
  await crearFuente(FUENTE, {
    rapida: "select * from (values ('Norte', 10), ('Sur', 20), ('Norte', 5)) as v(tienda, venta)",
    lenta: "select * from (values ('Este', 7), ('Oeste', 3)) as v(tienda, venta)",
  });
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas por partes");
  const rapida = await publicarDataset(page, conexion, "Ventas rápidas", "rapida");
  const lenta = await publicarDataset(page, conexion, "Ventas lentas", "lenta");
  const creada = await page.request.post(`${API}/pages`, {
    data: {
      name: "Página por partes",
      slug: "por-partes",
      document: {
        schemaVersion: 1,
        title: "Ventas por partes",
        datasets: { rapida: { id: rapida }, lenta: { id: lenta } },
        variables: {},
        widgets: [
          porTienda("rapido", "Ventas rápidas", "rapida", 0),
          porTienda("lento", "Ventas lentas", "lenta", 1),
        ],
      },
    },
  });
  const cuerpo = (await creada.json()) as {
    page: { id: string };
    version: { id: string };
    check: { problems: unknown[] };
  };
  expect(creada.status(), JSON.stringify(cuerpo)).toBe(201);
  expect(cuerpo.check.problems).toEqual([]);
  const publicada = await page.request.post(
    `${API}/pages/${cuerpo.page.id}/versions/${cuerpo.version.id}/publish`,
    { data: {} },
  );
  expect(publicada.status(), await publicada.text()).toBe(200);

  // The viewer only has `page.view`: their data goes out through the page (ADR 0183).
  const contexto = await browser.newContext({ locale: "es-ES", viewport });
  const lector = await entrarComoLector(page, () => contexto.newPage());
  const pedidos: string[] = [];
  lector.on("request", (pedido) => {
    if (/\/pages\/[0-9a-f-]+\/data$/.test(pedido.url())) pedidos.push(pedido.url());
  });
  const textos = await textosDe("es");

  const soltar = await retenerTabla("lenta");
  try {
    await lector.goto(rutaDe("por-partes"));
    const rapido = celda(lector, "Ventas rápidas");
    await expect(rapido.getByRole("cell", { name: "Norte", exact: true })).toBeVisible();
    await expect(rapido.getByRole("cell", { name: "15", exact: true })).toBeVisible();
    await expect(rapido.getByRole("cell", { name: "20", exact: true })).toBeVisible();
    // The slow one keeps waiting for the source, in the same response.
    const lento = celda(lector, "Ventas lentas");
    await lento.scrollIntoViewIfNeeded();
    await expect(lento.getByRole("status")).toContainText(textos.loading);
    expect(pedidos).toHaveLength(1);
  } finally {
    await soltar();
  }
  const lento = celda(lector, "Ventas lentas");
  await expect(lento.getByRole("cell", { name: "Este", exact: true })).toBeVisible();
  await expect(lento.getByRole("cell", { name: "7", exact: true })).toBeVisible();
  expect(pedidos).toHaveLength(1);
  await contexto.close();
}
