/**
 * What is common to the walkthrough of variables through the real data route (tasks 8 and 10 of F2,
 * ADR 0183, 0178 and 0185), on desktop and on a phone. A viewer opens a page with a region
 * variable; changing it through the address or going back to the page one changes the widget data,
 * which comes from the source through the batch route with that variable. A value that does not
 * match in the address goes back to the page one, it says so, and the page stays whole. Everything
 * is made up.
 */
import type { Browser, Request } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { celda, entrarComoLector, rutaDe } from "./visor";
import { publicarDataset } from "./visor-por-partes";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "visor_variables_ruta", clave: "clave-inventada-variables-1" };
const SLUG = "ventas-por-region";
const TITULO = "Ventas de la región";

/** What the viewer asked the route: the variables of each request, in order. */
function pedidosDeDatos(page: Page): Readonly<Record<string, unknown>>[] {
  const vistos: Readonly<Record<string, unknown>>[] = [];
  page.on("request", (pedido: Request) => {
    if (!/\/pages\/[0-9a-f-]+\/data$/.test(pedido.url())) return;
    // The home draws this same page small, with its starting values, and asks for its data on its own.
    if (!new URL(pedido.frame().url()).pathname.endsWith(rutaDe(SLUG))) return;
    const cuerpo = pedido.postDataJSON() as { variables: Record<string, unknown> };
    vistos.push(cuerpo.variables);
  });
  return vistos;
}

/** What the widget says: the store and its total, with it on screen. */
async function muestra(page: Page, tienda: string, total: string): Promise<void> {
  const lugar = celda(page, TITULO);
  await lugar.scrollIntoViewIfNeeded();
  await expect(lugar.getByRole("cell", { name: tienda, exact: true })).toBeVisible();
  await expect(lugar.getByRole("cell", { name: total, exact: true })).toBeVisible();
  // Only the chosen region: the filter is applied by the server with the variable.
  await expect(lugar.getByRole("cell")).toHaveCount(2);
}

const consulta = (page: Page) => new URL(page.url()).search;
const avisos = (page: Page) => page.locator("[data-mx-variables]").getByRole("status");
const volver = (page: Page) =>
  page.getByRole("button", { name: es.viewer.variables.reset, exact: true });

export async function recorrerVariablesPorLaRuta(
  page: Page,
  browser: Browser,
  viewport: { width: number; height: number },
): Promise<void> {
  await completarPrimerArranque(page);
  await crearFuente(FUENTE, {
    ventas:
      "select * from (values ('Norte', 10), ('Sur', 20), ('Norte', 5), ('Este', 7)) as v(tienda, venta)",
  });
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas por región");
  const ventas = await publicarDataset(page, conexion, "Ventas", "ventas");
  const caja = { x: 0, y: 0, w: 12, h: 3 };
  const creada = await page.request.post(`${API}/pages`, {
    data: {
      name: "Ventas por región",
      slug: SLUG,
      document: {
        schemaVersion: 1,
        title: "Ventas por región",
        datasets: { ventas: { id: ventas } },
        variables: { region: { type: "choice", label: "Región", default: "Norte" } },
        widgets: [
          {
            id: "region",
            type: "x-mixto-prueba-valor",
            typeVersion: 1,
            title: TITULO,
            layout: { phone: caja, tablet: caja, desktop: caja },
            options: {},
            data: {
              dataset: "ventas",
              params: {},
              shape: {
                filters: [
                  { field: "tienda", op: "eq", value: { kind: "variable", name: "region" } },
                ],
                groupBy: ["tienda"],
                measures: [{ name: "total", agg: "sum", field: "venta" }],
              },
              slots: { values: ["tienda", "total"] },
            },
          },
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

  // Beto only has `page.view`: their data goes out through the page (ADR 0183).
  const contexto = await browser.newContext({ locale: "es-ES", viewport });
  const beto = await entrarComoLector(page, () => contexto.newPage());
  const pedidos = pedidosDeDatos(beto);
  const errores: string[] = [];
  beto.on("response", (r) => {
    if (/\/pages\/[0-9a-f-]+\/data$/.test(r.url()) && r.status() !== 200) {
      errores.push(`${r.status()} ${r.url()}`);
    }
  });
  const ruta = rutaDe(SLUG);

  // With the page value: the north, 10 + 5.
  await beto.goto(ruta);
  await expect.poll(() => consulta(beto)).toBe("?v.region=Norte");
  await muestra(beto, "Norte", "15");
  expect(pedidos).toEqual([{ region: "Norte" }]);

  // Through the address: the south. The route was asked with the new variable.
  await beto.goto(`${ruta}?v.region=Sur`);
  await muestra(beto, "Sur", "20");
  await expect.poll(() => pedidos.at(-1)).toEqual({ region: "Sur" });
  await sinDesbordeHorizontal(beto, "la vista del sur");

  // Through the page control: going back to its values asks again, without reloading.
  await beto.evaluate(() => Reflect.set(window, "__sinRecargar", true));
  const antes = pedidos.length;
  await volver(beto).click();
  await expect.poll(() => consulta(beto)).toBe("?v.region=Norte");
  await muestra(beto, "Norte", "15");
  await expect.poll(() => pedidos.length).toBe(antes + 1);
  expect(pedidos.at(-1)).toEqual({ region: "Norte" });
  expect(await beto.evaluate(() => Reflect.get(window, "__sinRecargar"))).toBe(true);

  // A value that does not match: it goes back to the page one, it says so, and the page stays
  // whole.
  await beto.goto(`${ruta}?v.region=`);
  await expect(avisos(beto)).toContainText(
    es.viewer.variables.rejected.replace("{names}", "Región"),
  );
  await expect.poll(() => consulta(beto)).toBe("?v.region=Norte");
  await muestra(beto, "Norte", "15");
  expect(pedidos.at(-1)).toEqual({ region: "Norte" });
  await sinDesbordeHorizontal(beto, "el aviso de un valor que no calza");

  // No data request came out with an error.
  expect(errores).toEqual([]);
  await contexto.close();
}
