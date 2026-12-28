/**
 * Lo común de los recorridos del visor (ADR 0166): una página publicada con widgets de prueba y la
 * implementación de prueba de la fuente de datos: el navegador reemplaza la ruta de datos en lote
 * por una que responde por partes y deja una respuesta abierta a propósito, para mostrar cada estado
 * sin depender de la fuente. La ruta de verdad (tarea 8, ADR 0183) la recorre
 * `visor-por-partes.ts`. Todo es inventado.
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

/** Un widget del documento: en teléfono, a lo ancho y en el orden dado. */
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

/** Los widgets de la página de prueba, con el estado que cada uno tiene que mostrar. */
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

/** La instalación, un dataset publicado y la base para publicar páginas. */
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

/** Crea una página con estos widgets y, si se pide, la publica. */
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
 * La implementación de prueba de la fuente de datos: reemplaza `fetch` solo para la ruta de datos.
 * Responde por partes en una respuesta que no se cierra: «colgado» nunca recibe la suya. Anota
 * cada petición en `window.__pedidosDeDatos`.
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
          // Sin cerrar: «colgado» sigue en carga. La corta el visor a los 120 s de silencio.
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
 * Cada widget de la página de prueba muestra su estado, en el idioma que diga `textos`. Cada celda
 * se mira con ella en pantalla, como la miraría una persona: lo que está lejos no se dibuja hasta
 * acercarse (ADR 0166), así que no se supone en qué parte de la página se está.
 */
export async function comprobarEstados(page: Page, textos: Textos): Promise<void> {
  const enPantalla = async (titulo: string) => {
    const lugar = celda(page, titulo);
    await lugar.scrollIntoViewIfNeeded();
    return lugar;
  };
  const listo = await enPantalla("Tiendas listas");
  await expect(listo.getByRole("cell", { name: "Norte" })).toBeVisible();
  // El número se escribe con el idioma del espacio, con la pantalla en `es` y en `en` (ADR 0164).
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

/** Los textos, leídos de las claves de idioma de la app: aquí no se copia ninguno. */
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

// ── Qué código se descarga ─────────────────────────────────────────────────────────────

export const MARCA_VALOR = "mx-marca-prueba-valor";
export const MARCA_ROTA = "mx-marca-prueba-rota";
/** El presupuesto de F2: la carga inicial del visor, comprimida, bajo 200 kB. */
/** Un atributo que solo escribe el menú de Radix: dice qué guion lo trae. */
export const MARCA_MENU = "data-radix-menu-content";
export const PRESUPUESTO_BYTES = 200_000;

/** Los bytes comprimidos (gzip) de estos guiones. */
export const comprimidos = (guiones: readonly Guion[]) =>
  guiones.reduce((total, g) => total + gzipSync(g.texto).byteLength, 0);

/** Beto entra como lector. Devuelve su página, en una sesión aparte. */
export async function entrarComoLector(page: Page, nuevo: () => Promise<Page>): Promise<Page> {
  const enlace = await invitar(page, INVITADO.correo, "Lector");
  const delLector = await nuevo();
  await aceptarInvitacion(delLector, enlace, INVITADO);
  return delLector;
}
