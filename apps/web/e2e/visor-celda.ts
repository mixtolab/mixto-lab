/**
 * Lo común de los recorridos que miden la celda de un widget en cada estado (ADR 0182): una
 * página con widgets de 2 filas, una fuente de datos de prueba que responde cuando el recorrido lo
 * dice (no por plazos) y la medida de cada celda. Todo es inventado.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "./fixtures";
import { celda } from "./visor";

type Caja = { x: number; y: number; w: number; h: number };

/** Cuántas filas de la grilla mide cada widget: dos, la medida de un indicador. */
const FILAS = 2;
const caja = (x: number, y: number, w: number): Caja => ({ x, y, w, h: FILAS });

/** Un widget de prueba con datos, de dos filas: en teléfono, a lo ancho y en el orden dado. */
function widget(id: string, title: string, desktop: Caja, phoneRow: number) {
  return {
    id,
    type: "x-mixto-prueba-valor",
    typeVersion: 1,
    title,
    layout: {
      phone: caja(0, phoneRow * FILAS, 12),
      tablet: desktop,
      desktop,
    },
    options: {},
    data: {
      dataset: "ventas",
      params: {},
      shape: { groupBy: ["tienda"] },
      slots: { values: ["tienda"] },
    },
  };
}

/**
 * La página: tres widgets en una fila y uno debajo. «Con cambio» pasa por cargando, error, otra vez
 * cargando y datos; «Sin datos» por cargando y vacío; «Cargando» no sale de ahí; «Lo de abajo» es
 * el que sube si la fila de arriba se achica.
 */
export const WIDGETS_DE_LA_CELDA = [
  widget("cambia", "Con cambio", caja(0, 0, 4), 0),
  widget("vacio", "Sin datos", caja(4, 0, 4), 1),
  widget("espera", "Cargando", caja(8, 0, 4), 2),
  widget("abajo", "Lo de abajo", caja(0, FILAS, 12), 3),
];

export const TITULOS = WIDGETS_DE_LA_CELDA.map((w) => w.title);
export const ABAJO = "Lo de abajo";

export type Parte = "ok" | "vacio" | "error";

/**
 * Reemplaza `fetch` solo para la ruta de datos. Cada petición abre una respuesta que no se cierra;
 * el recorrido le entrega a un widget su parte cuando quiere con `responder`. Así cada estado dura
 * lo que el recorrido necesita para medirlo, sin esperas por tiempo.
 */
export async function fuenteControlada(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Abierta = {
      widgets: string[];
      controller: ReadableStreamDefaultController<Uint8Array>;
    };
    const abiertas: Abierta[] = [];
    Reflect.set(window, "__abiertas", abiertas);
    const encoder = new TextEncoder();
    const resultado = (filas: unknown[][]) => ({
      columns: [{ name: "tienda", type: "text", role: "dimension" }],
      rows: filas,
      slots: { values: ["tienda"] },
      restRow: null,
      rowsBeforeLimit: filas.length,
      truncated: false,
    });
    Reflect.set(window, "__responder", (id: string, parte: string) => {
      const abierta = [...abiertas].reverse().find((a) => a.widgets.includes(id));
      if (!abierta) throw new Error(`no hay una petición abierta para ${id}`);
      const cuerpo =
        parte === "error"
          ? { widget: id, status: "error", code: "source_error", sourceClass: "timeout" }
          : {
              widget: id,
              status: "ok",
              data: {
                main: resultado(parte === "vacio" ? [] : [["Norte"], ["Sur"]]),
                extra: {},
              },
            };
      abierta.controller.enqueue(encoder.encode(`${JSON.stringify(cuerpo)}\n`));
    });
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/\/pages\/[0-9a-f-]+\/data$/.test(url)) return original(input, init);
      const pedido = JSON.parse(String(init?.body)) as { widgets: string[] };
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          abiertas.push({ widgets: pedido.widgets, controller });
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

/** Cuántas peticiones de datos tiene abiertas la página. */
export const abiertas = (page: Page): Promise<number> =>
  page.evaluate(() => Reflect.get(window, "__abiertas").length);

/** Le entrega a un widget su parte en la petición abierta más reciente que lo incluye. */
export async function responder(page: Page, id: string, parte: Parte): Promise<void> {
  await page.evaluate(([i, p]) => Reflect.get(window, "__responder")(i, p), [id, parte]);
}

export interface Medida {
  /** Lo que mide la celda. */
  readonly alto: number;
  /** Lo que la grilla le da: el alto mínimo de su caja. */
  readonly dado: number;
  /** Dónde empieza la celda, desde lo alto de la página: si algo de arriba cambia de alto, esto se mueve. */
  readonly arriba: number;
}

/** Mide una celda y dónde empieza, desde lo alto de la página (no de la ventana). */
export function medir(page: Page, titulo: string): Promise<Medida> {
  return celda(page, titulo).evaluate((e) => {
    const caja = e.getBoundingClientRect();
    const dado = Number.parseFloat(getComputedStyle(e).minHeight);
    return { alto: caja.height, dado, arriba: caja.top + window.scrollY };
  });
}

/** Cada paso que se midió: en qué estado quedó cada celda y cuánto medían. */
export interface Paso {
  readonly estado: string;
  readonly celdas: Readonly<Record<string, Medida>>;
}

async function medirTodas(page: Page, estado: string): Promise<Paso> {
  const celdas: Record<string, Medida> = {};
  for (const titulo of TITULOS) celdas[titulo] = await medir(page, titulo);
  return { estado, celdas };
}

/**
 * Lleva la página por los cuatro estados (cargando, sin datos, error, con datos) y mide cada celda
 * en cada uno. `capturar` recibe el nombre de cada paso para guardar una imagen si se pide.
 */
export async function recorrerEstados(
  page: Page,
  textos: { loading: string; empty: string; timeout: string },
  capturar: (nombre: string) => Promise<void>,
): Promise<Paso[]> {
  const pasos: Paso[] = [];
  const cambia = celda(page, "Con cambio");
  const vacia = celda(page, "Sin datos");
  const abajo = celda(page, ABAJO);

  // 1. Cargando: la petición está abierta y nadie respondió.
  await expect.poll(() => abiertas(page)).toBe(1);
  await expect(cambia.getByRole("status")).toContainText(textos.loading);
  await expect(celda(page, "Cargando").getByRole("status")).toContainText(textos.loading);
  pasos.push(await medirTodas(page, "cargando"));
  await capturar("1-cargando");

  // 2. Sin datos y error.
  await responder(page, "vacio", "vacio");
  await responder(page, "cambia", "error");
  await expect(vacia).toContainText(textos.empty);
  await expect(cambia.getByRole("alert")).toContainText(textos.timeout);
  pasos.push(await medirTodas(page, "sin datos y error"));
  await capturar("2-sin-datos-y-error");

  // 3. «Intentar de nuevo»: vuelve a cargando, con una petición nueva.
  await cambia.getByRole("button").click();
  await expect.poll(() => abiertas(page)).toBe(2);
  await expect(cambia.getByRole("status")).toContainText(textos.loading);
  pasos.push(await medirTodas(page, "cargando otra vez"));

  // 4. Con datos: el que cambia y el de abajo.
  await responder(page, "cambia", "ok");
  await abajo.scrollIntoViewIfNeeded();
  await responder(page, "abajo", "ok");
  await expect(cambia.getByRole("cell", { name: "Norte" })).toBeVisible();
  await expect(abajo.getByRole("cell", { name: "Norte" })).toBeVisible();
  pasos.push(await medirTodas(page, "con datos"));
  await capturar("3-con-datos");
  return pasos;
}

/** Guarda una captura en la carpeta que diga `CAPTURAS_DEL_VISOR`, si la hay. */
export function capturadorEn(page: Page, prefijo: string): (nombre: string) => Promise<void> {
  const carpeta = process.env.CAPTURAS_DEL_VISOR;
  return async (nombre) => {
    if (!carpeta) return;
    mkdirSync(carpeta, { recursive: true });
    await page.screenshot({ path: path.join(carpeta, `${prefijo}-${nombre}.png`), fullPage: true });
  };
}

/**
 * Lo que el visor promete: en cada estado, cada celda mide lo que la grilla le da, y nada de lo
 * que está debajo se mueve cuando llegan los datos.
 */
export function comprobarQueLaCeldaNoCambia(pasos: readonly Paso[]): void {
  expect(pasos.map((p) => p.estado)).toEqual([
    "cargando",
    "sin datos y error",
    "cargando otra vez",
    "con datos",
  ]);
  const final = pasos[pasos.length - 1];
  if (!final) throw new Error("no se midió ningún paso");
  for (const paso of pasos) {
    for (const titulo of TITULOS) {
      const medida = paso.celdas[titulo];
      const meta = final.celdas[titulo];
      if (!medida || !meta) throw new Error(`falta la medida de ${titulo} en ${paso.estado}`);
      expect(medida.dado, `lo que la grilla da a «${titulo}»`).toBeGreaterThan(0);
      // Mide lo que la grilla le da, en cada estado...
      expect(medida.alto, `alto de «${titulo}» (${paso.estado})`).toBeCloseTo(medida.dado, 1);
      // ...y lo de abajo no se mueve respecto de cuando ya hay datos.
      expect(medida.arriba, `dónde empieza «${titulo}» (${paso.estado})`).toBeCloseTo(
        meta.arriba,
        1,
      );
    }
  }
}
