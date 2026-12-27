/**
 * Lo común del recorrido de las variables por la ruta de datos de verdad (tareas 8 y 10 de F2, ADR
 * 0183, 0178 y 0185), en escritorio y en teléfono. Un lector abre una página con una variable de
 * región; cambiarla por la dirección o volver a la de la página cambia los datos del widget, que
 * salen de la fuente por la ruta en lote con esa variable. Un valor que no calza en la dirección
 * vuelve al de la página, lo dice, y la página sigue entera. Todo es inventado.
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

/** Lo que el visor le pidió a la ruta: las variables de cada petición, en orden. */
function pedidosDeDatos(page: Page): Readonly<Record<string, unknown>>[] {
  const vistos: Readonly<Record<string, unknown>>[] = [];
  page.on("request", (pedido: Request) => {
    if (!/\/pages\/[0-9a-f-]+\/data$/.test(pedido.url())) return;
    const cuerpo = pedido.postDataJSON() as { variables: Record<string, unknown> };
    vistos.push(cuerpo.variables);
  });
  return vistos;
}

/** Lo que dice el widget: la tienda y su total, con él en pantalla. */
async function muestra(page: Page, tienda: string, total: string): Promise<void> {
  const lugar = celda(page, TITULO);
  await lugar.scrollIntoViewIfNeeded();
  await expect(lugar.getByRole("cell", { name: tienda, exact: true })).toBeVisible();
  await expect(lugar.getByRole("cell", { name: total, exact: true })).toBeVisible();
  // Solo la región elegida: el filtro lo aplica el servidor con la variable.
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

  // Beto solo tiene `page.view`: sus datos salen por la página (ADR 0183).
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

  // Con el valor de la página: el norte, 10 + 5.
  await beto.goto(ruta);
  await expect.poll(() => consulta(beto)).toBe("?v.region=Norte");
  await muestra(beto, "Norte", "15");
  expect(pedidos).toEqual([{ region: "Norte" }]);

  // Por la dirección: el sur. La ruta se pidió con la variable nueva.
  await beto.goto(`${ruta}?v.region=Sur`);
  await muestra(beto, "Sur", "20");
  await expect.poll(() => pedidos.at(-1)).toEqual({ region: "Sur" });
  await sinDesbordeHorizontal(beto, "la vista del sur");

  // Por el control de la página: volver a sus valores pide de nuevo, sin recargar.
  await beto.evaluate(() => Reflect.set(window, "__sinRecargar", true));
  const antes = pedidos.length;
  await volver(beto).click();
  await expect.poll(() => consulta(beto)).toBe("?v.region=Norte");
  await muestra(beto, "Norte", "15");
  await expect.poll(() => pedidos.length).toBe(antes + 1);
  expect(pedidos.at(-1)).toEqual({ region: "Norte" });
  expect(await beto.evaluate(() => Reflect.get(window, "__sinRecargar"))).toBe(true);

  // Un valor que no calza: vuelve al de la página, lo dice, y la página sigue entera.
  await beto.goto(`${ruta}?v.region=`);
  await expect(avisos(beto)).toContainText(
    es.viewer.variables.rejected.replace("{names}", "Región"),
  );
  await expect.poll(() => consulta(beto)).toBe("?v.region=Norte");
  await muestra(beto, "Norte", "15");
  expect(pedidos.at(-1)).toEqual({ region: "Norte" });
  await sinDesbordeHorizontal(beto, "el aviso de un valor que no calza");

  // Ninguna petición de datos salió con error.
  expect(errores).toEqual([]);
  await contexto.close();
}
