/**
 * What is common to the viewer walkthroughs (ADR 0166): a published page with test widgets and the
 * test implementation of the data source: the browser replaces the batch data route with one that
 * responds in parts and leaves a response open on purpose, to show each state without depending on
 * the source. The real route (task 8, ADR 0183) is walked by `visor-por-partes.ts`. Everything is
 * made up.
 */
import { gzipSync } from "node:zlib";
import { plainColumn } from "@mixto/core";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import type { Guion } from "./guiones";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "visor_prueba", clave: "clave-inventada-del-visor-1" };

type Caja = { x: number; y: number; w: number; h: number };
const caja = (x: number, y: number, w: number, h = 3): Caja => ({ x, y, w, h });

/** A widget of the document: on a phone, full width and in the given order. */
function widget(id: string, type: string, title: string, desktop: Caja, phoneRow: number) {
  return {
    id,
    type,
    typeVersion: 1,
    title,
    layout: {
      phone: caja(0, phoneRow * desktop.h, 12, desktop.h),
      tablet: desktop,
      desktop,
    },
    options: {},
    ...(type === "x-mixto-prueba-valor"
      ? {
          data: {
            dataset: "ventas",
            params: {},
            shape: { groupBy: ["tienda"] },
            slots: { values: ["tienda"] },
          },
        }
      : {}),
  };
}

const VALOR = "x-mixto-prueba-valor";
const ROTA = "x-mixto-prueba-rota";

/** The widgets of the test page, with the state each has to show. */
export const WIDGETS = [
  widget("listo", VALOR, "Tiendas listas", caja(0, 0, 4), 0),
  widget("roto", ROTA, "Widget roto", caja(4, 0, 4), 1),
  widget("colgado", VALOR, "Widget colgado", caja(8, 0, 4), 2),
  widget("vacio", VALOR, "Widget sin datos", caja(0, 3, 4), 3),
  widget("falla", VALOR, "Widget con falla", caja(4, 3, 4), 4),
  widget("cortado", VALOR, "Widget incompleto", caja(8, 3, 4), 5),
  widget("atrasado", VALOR, "Widget atrasado", caja(0, 6, 4), 6),
  widget("vedado", VALOR, "Widget sin permiso", caja(4, 6, 4), 7),
];

export interface Preparado {
  readonly pageId: string;
  readonly slug: string;
}

/** The installation, a published dataset and the base to publish pages. */
export async function prepararDataset(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  await crearFuente(FUENTE, {
    ventas: "select * from (values ('Norte', 10), ('Sur', 20)) as v(tienda, venta)",
  });
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas del visor");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas por tienda" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select tienda, venta from ventas",
      definition: {
        parameters: [],
        columns: [plainColumn("tienda", "text"), plainColumn("venta", "integer")],
        references: [],
        summaryOf: null,
      },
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

/** Creates a page with these widgets and, if asked, publishes it. */
export async function crearPagina(
  page: Page,
  datasetId: string,
  slug: string,
  widgets: readonly object[],
  publicar = true,
  variables: object = {},
): Promise<Preparado> {
  const creada = await page.request.post(`${API}/pages`, {
    data: {
      name: `Página ${slug}`,
      slug,
      document: {
        schemaVersion: 1,
        title: "Ventas de prueba",
        datasets: { ventas: { id: datasetId } },
        variables,
        widgets,
      },
    },
  });
  const cuerpo = (await creada.json()) as {
    page: { id: string };
    version: { id: string };
    check: { publishable: boolean; problems: unknown[] };
  };
  expect(creada.status(), JSON.stringify(cuerpo)).toBe(201);
  expect(cuerpo.check.problems).toEqual([]);
  if (publicar) {
    const publicada = await page.request.post(
      `${API}/pages/${cuerpo.page.id}/versions/${cuerpo.version.id}/publish`,
      { data: {} },
    );
    expect(publicada.status(), await publicada.text()).toBe(200);
  }
  return { pageId: cuerpo.page.id, slug };
}

export const rutaDe = (slug: string) => `/w/${ESPACIO.direccion}/p/${slug}`;

/**
 * The test implementation of the data source: replaces `fetch` only for the data route. Responds in
 * parts in a response that does not close: «colgado» never receives its own. Notes each request in
 * `window.__pedidosDeDatos`.
 */
export async function fuenteDeDatosDePrueba(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const pedidos: unknown[] = [];
    Reflect.set(window, "__pedidosDeDatos", pedidos);
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/\/pages\/[0-9a-f-]+\/data$/.test(url)) return original(input, init);
      const pedido = JSON.parse(String(init?.body)) as { widgets: string[] };
      pedidos.push(pedido);
      const resultado = (filas: unknown[][], truncated = false) => ({
        columns: [{ name: "tienda", type: "text", role: "dimension" }],
        rows: filas,
        slots: { values: ["tienda"] },
        restRow: null,
        rowsBeforeLimit: filas.length,
        truncated,
      });
      const ok = (widget: string, filas: unknown[][], extra: object = {}, truncated = false) => ({
        widget,
        status: "ok",
        data: { main: resultado(filas, truncated), extra: {} },
        ...extra,
      });
      const partes: Record<string, object> = {
        listo: {
          widget: "listo",
          status: "ok",
          data: {
            main: {
              ...resultado([
                ["Norte", "1234567.5"],
                ["Sur", "2"],
              ]),
              columns: [
                { name: "tienda", type: "text", role: "dimension" },
                { name: "monto", type: "decimal", role: "measure" },
              ],
            },
            extra: {},
          },
        },
        vacio: ok("vacio", []),
        falla: { widget: "falla", status: "error", code: "source_error", sourceClass: "timeout" },
        cortado: ok("cortado", [["Centro"]], {}, true),
        atrasado: ok("atrasado", [["Oriente"]], { stale: true }),
        vedado: { widget: "vedado", status: "forbidden" },
        lejos: ok("lejos", [["Poniente"]]),
      };
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const id of pedido.widgets) {
            const parte = partes[id];
            if (parte) controller.enqueue(encoder.encode(`${JSON.stringify(parte)}\n`));
          }
          // Not closed: «colgado» stays loading. The viewer cuts it at 120 s of silence.
          init?.signal?.addEventListener("abort", () => controller.error(new Error("abortada")));
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    };
  });
}

export const celda = (page: Page, titulo: string) =>
  page.getByRole("region", { name: titulo, exact: true });

/**
 * Each widget of the test page shows its state, in the language `textos` says. Each cell is looked
 * at with it on screen, as a person would look at it: what is far is not drawn until approached
 * (ADR 0166), so it is not assumed which part of the page one is on.
 */
export async function comprobarEstados(page: Page, textos: Textos): Promise<void> {
  const enPantalla = async (titulo: string) => {
    const lugar = celda(page, titulo);
    await lugar.scrollIntoViewIfNeeded();
    return lugar;
  };
  const listo = await enPantalla("Tiendas listas");
  await expect(listo.getByRole("cell", { name: "Norte" })).toBeVisible();
  // The number is written with the workspace language, with the screen in `es` and in `en` (ADR
  // 0164).
  await expect(listo.getByRole("cell", { name: "1.234.567,5", exact: true })).toBeVisible();
  const roto = await enPantalla("Widget roto");
  await expect(roto.getByRole("alert")).toContainText(textos.crashed);
  await expect(roto.getByRole("alert")).toContainText(textos.brokenTitle);
  const colgado = await enPantalla("Widget colgado");
  await expect(colgado.getByRole("status")).toContainText(textos.loading);
  await expect(await enPantalla("Widget sin datos")).toContainText(textos.empty);
  const falla = await enPantalla("Widget con falla");
  await expect(falla.getByRole("alert")).toContainText(textos.timeout);
  const cortado = await enPantalla("Widget incompleto");
  await expect(cortado).toContainText(textos.truncated);
  await expect(cortado.getByRole("cell", { name: "Centro" })).toBeVisible();
  const atrasado = await enPantalla("Widget atrasado");
  await expect(atrasado).toContainText(textos.stale);
  await expect(atrasado.getByRole("cell", { name: "Oriente" })).toBeVisible();
  await expect(await enPantalla("Widget sin permiso")).toContainText(textos.forbidden);
}

export interface Textos {
  readonly crashed: string;
  readonly brokenTitle: string;
  readonly loading: string;
  readonly empty: string;
  readonly timeout: string;
  readonly truncated: string;
  readonly stale: string;
  readonly forbidden: string;
}

/** The texts, read from the app's language keys: none is copied here. */
export async function textosDe(idioma: "es" | "en"): Promise<Textos> {
  const { default: m } = await import(`../messages/${idioma}.json`, { with: { type: "json" } });
  return {
    crashed: m.viewer.crashed,
    brokenTitle: m.viewer.brokenTitle,
    loading: m.dataStates.loading.title,
    empty: m.dataStates.empty.title,
    timeout: m.viewer.sourceErrors.timeout,
    truncated: m.dataStates.truncated.title,
    stale: m.dataStates.stale.title,
    forbidden: m.dataStates.forbidden.title,
  };
}

// ── What code is downloaded ────────────────────────────────────────────────────────────

export const MARCA_VALOR = "mx-marca-prueba-valor";
export const MARCA_ROTA = "mx-marca-prueba-rota";
/** The F2 budget: the viewer's initial load, compressed, under 200 kB. */
/** An attribute only the Radix menu writes: it says which script brings it. */
export const MARCA_MENU = "data-radix-menu-content";
export const PRESUPUESTO_BYTES = 200_000;

/** The compressed (gzip) bytes of these scripts. */
export const comprimidos = (guiones: readonly Guion[]) =>
  guiones.reduce((total, g) => total + gzipSync(g.texto).byteLength, 0);

/** Beto signs in as viewer. Returns their page, in a separate session. */
export async function entrarComoLector(page: Page, nuevo: () => Promise<Page>): Promise<Page> {
  const enlace = await invitar(page, INVITADO.correo, "Lector");
  const delLector = await nuevo();
  await aceptarInvitacion(delLector, enlace, INVITADO);
  return delLector;
}
