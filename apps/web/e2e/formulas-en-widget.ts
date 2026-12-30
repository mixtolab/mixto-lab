/**
 * What is common to the walkthrough of formulas in a widget (ADR 0274), on desktop and on a phone. A viewer
 * opens a page with two widgets that calculate with formulas. The table has more rows than the walkthroughs
 * installation admits, so the summaries are made by the source. The widget shows the figures and says with
 * which formulas they are calculated, except the one whoever built the page turned off; an unchosen variable
 * is told by its label. Nothing of the data route is replaced. Everything is made up.
 */
import { plainColumn } from "@mixto/core";
import { parseFormula } from "@mixto/core/formula";
import type { Browser } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { celda, entrarComoLector, rutaDe } from "./visor";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "formulas_widget", clave: "clave-inventada-formulas-1" };
const SLUG = "margen-por-tienda";

/**
 * Sixty rows, twenty per store: Norte sells 200 and spends 120; Sur, 400 and 300; Este, 600 and 300.
 */
const VENTAS = `select (array['Norte','Sur','Este'])[1 + n % 3] as tienda,
  (array[10, 20, 30])[1 + n % 3] as venta, (array[6, 15, 15])[1 + n % 3] as costo
  from generate_series(1, 60) as n`;

const MARGEN = "([venta] - SUM([costo])) / [venta]";
const PARTE = "[venta] / TOTAL([venta])";
const AVANCE = "[venta] / @meta";

function formula(name: string, text: string, showFormula?: false) {
  const leida = parseFormula(text, { kind: "dataset", isMeasure: (one) => one === "venta" });
  if (!leida.ok) throw new Error(`${text}: ${leida.problem.reason}`);
  return {
    name,
    op: "formula",
    formula: leida.formula,
    ...(showFormula === undefined ? {} : { showFormula }),
  };
}

const suma = { name: "venta", agg: "sum", field: "venta" };

function widget(id: string, type: string, title: string, x: number, w: number, data: object) {
  const caja = { x, y: 0, w, h: 4 };
  return {
    id,
    type,
    typeVersion: 1,
    title,
    layout: { phone: { x: 0, y: x, w: 12, h: 4 }, tablet: caja, desktop: caja },
    options: {},
    data: { dataset: "ventas", params: {}, ...data },
  };
}

async function publicarVentas(page: Page): Promise<string> {
  await crearFuente(FUENTE, { ventas: VENTAS });
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas con costo");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas con costo" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select tienda, venta, costo from ventas",
      definition: {
        parameters: [],
        columns: [
          plainColumn("tienda", "text"),
          plainColumn("venta", "integer"),
          plainColumn("costo", "integer"),
        ],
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

async function publicarPagina(page: Page, datasetId: string): Promise<void> {
  const creada = await page.request.post(`${API}/pages`, {
    data: {
      name: "Margen por tienda",
      slug: SLUG,
      document: {
        schemaVersion: 3,
        title: "Margen por tienda",
        datasets: { ventas: { id: datasetId } },
        models: {},
        variables: { meta: { type: "number", label: "Meta del mes", default: null } },
        widgets: [
          widget("margen", "table", "Margen", 0, 8, {
            shape: {
              groupBy: ["tienda"],
              measures: [suma],
              calculated: [
                formula("margen", MARGEN),
                formula("parte", PARTE),
                formula("reserva", "[venta] * 2", false),
              ],
              sort: [{ field: "tienda", direction: "asc" }],
            },
            slots: { columns: ["tienda", "margen", "parte", "reserva"] },
          }),
          widget("avance", "kpi-card", "Avance", 8, 4, {
            shape: { measures: [suma], calculated: [formula("avance", AVANCE)] },
            slots: { value: ["avance"] },
          }),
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
}

export async function recorrerFormulas(
  page: Page,
  browser: Browser,
  viewport: { width: number; height: number },
): Promise<void> {
  await completarPrimerArranque(page);
  await publicarPagina(page, await publicarVentas(page));

  const contexto = await browser.newContext({ locale: "es-ES", viewport });
  const beto = await entrarComoLector(page, () => contexto.newPage());
  await beto.goto(rutaDe(SLUG));

  const margen = celda(beto, "Margen");
  await margen.scrollIntoViewIfNeeded();
  // On a phone the table is drawn as cards: each store is an item of the list.
  const tienda = (nombre: string) =>
    margen.getByRole("row").or(margen.getByRole("listitem")).filter({ hasText: nombre });
  // Este: (600 - 300) / 600, 600 of 1200 and double 600.
  await expect(tienda("Este")).toContainText("0,5");
  await expect(tienda("Este")).toContainText("1200");
  await expect(tienda("Norte")).toContainText("0,4");
  await expect(tienda("Sur")).toContainText("0,25");

  // The formulas are closed until asked for. The turned-off one is not there, not even in what
  // arrived.
  const comoSeCalcula = margen.getByText(es.viewer.formulas, { exact: true });
  await expect(margen.getByText(MARGEN, { exact: true })).toBeHidden();
  await comoSeCalcula.click();
  await expect(margen.getByText(MARGEN, { exact: true })).toBeVisible();
  await expect(margen.getByText(PARTE, { exact: true })).toBeVisible();
  await expect(margen.getByText("[venta] * 2", { exact: true })).toHaveCount(0);
  await sinDesbordeHorizontal(beto, "las fórmulas abiertas");

  // Without a goal, the calculation goes empty and which one is missing is said. On choosing it,
  // the notice goes.
  const avance = celda(beto, "Avance");
  await avance.scrollIntoViewIfNeeded();
  const falta = es.viewer.emptyVariables.replace("{names}", "Meta del mes");
  await expect(avance).toContainText(falta);
  await beto.goto(`${rutaDe(SLUG)}?v.meta=2400`);
  await avance.scrollIntoViewIfNeeded();
  await expect(avance).toContainText("0,5");
  await expect(avance).not.toContainText(falta);
  await sinDesbordeHorizontal(beto, "la meta elegida");
  await contexto.close();
}
