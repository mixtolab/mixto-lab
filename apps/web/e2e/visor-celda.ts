/**
 * What is common to the walkthroughs that measure a widget's cell in each state (ADR 0182): a page
 * with 2-row widgets, a test data source that responds when the walkthrough says so (not by
 * deadlines) and the measure of each cell. Everything is made up.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "./fixtures";
import { celda } from "./visor";

type Caja = { x: number; y: number; w: number; h: number };

/** How many grid rows each widget measures: two, the measure of a KPI. */
const FILAS = 2;
const caja = (x: number, y: number, w: number): Caja => ({ x, y, w, h: FILAS });

/** A test widget with data, of two rows: on a phone, full width and in the given order. */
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
 * The page: three widgets in a row and one below. «Con cambio» goes through loading, error, loading
 * again and data; «Sin datos» through loading and empty; «Cargando» does not leave that; «Lo de
 * abajo» is the one that moves up if the row above shrinks.
 */
export const WIDGETS_DE_LA_CELDA = [
  widget("cambia", "Con cambio", caja(0, 0, 4), 0),
  widget("vacio", "Sin datos", caja(4, 0, 4), 1),
  widget("espera", "Cargando", caja(8, 0, 4), 2),
  widget("abajo", "Lo de abajo", caja(0, FILAS, 12), 3),
];

/** As low as a cell gets, with no title, with one and with one that takes two lines; and a bit higher. */
export const LOW_WIDGETS = [1, 2, 3].flatMap((h, row) =>
  [
    "",
    `Low ${h}`,
    `A title that is long enough to take more than one line in a narrow column ${h}`,
  ].map((title, column) => {
    const at = row * 3 + column;
    const { title: _, ...one } = widget(`low_${at}`, "", caja(0, 0, 4), 0);
    const box = { x: column * 4, y: (h * (h - 1)) / 2, w: 4, h };
    return {
      ...one,
      ...(title === "" ? {} : { title }),
      layout: { phone: { x: 0, y: at * 3, w: 12, h }, tablet: box, desktop: box },
    };
  }),
);

export const TITULOS = WIDGETS_DE_LA_CELDA.map((w) => w.title);
export const ABAJO = "Lo de abajo";

export type Parte = "ok" | "vacio" | "error";

/**
 * Replaces `fetch` only for the data route. Each request opens a response that does not close; the
 * walkthrough delivers a widget its part when it wants with `responder`. That way each state lasts
 * what the walkthrough needs to measure it, without waits by time.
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

/** How many data requests the page has open. */
export const abiertas = (page: Page): Promise<number> =>
  page.evaluate(() => Reflect.get(window, "__abiertas").length);

/** Delivers a widget its part in the most recent open request that includes it. */
export async function responder(page: Page, id: string, parte: Parte): Promise<void> {
  await page.evaluate(([i, p]) => Reflect.get(window, "__responder")(i, p), [id, parte]);
}

export interface Medida {
  /** What the cell measures. */
  readonly alto: number;
  /** What the grid gives it: the minimum height of its box. */
  readonly dado: number;
  /** Where the cell starts, from the top of the page: if something above changes height, this moves. */
  readonly arriba: number;
}

/** Measures a cell and where it starts, from the top of the page (not of the window). */
export function medir(page: Page, titulo: string): Promise<Medida> {
  return celda(page, titulo).evaluate((e) => {
    const caja = e.getBoundingClientRect();
    const dado = Number.parseFloat(getComputedStyle(e).minHeight);
    return { alto: caja.height, dado, arriba: caja.top + window.scrollY };
  });
}

/** Each step that was measured: in what state each cell was left and how much they measured. */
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
 * Takes the page through the four states (loading, without data, error, with data) and measures
 * each cell in each one. `capturar` receives the name of each step to save an image if asked.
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

  // 1. Loading: the request is open and nobody responded.
  await expect.poll(() => abiertas(page)).toBe(1);
  await expect(cambia.getByRole("status")).toContainText(textos.loading);
  await expect(celda(page, "Cargando").getByRole("status")).toContainText(textos.loading);
  pasos.push(await medirTodas(page, "cargando"));
  await capturar("1-cargando");

  // 2. Without data and error.
  await responder(page, "vacio", "vacio");
  await responder(page, "cambia", "error");
  await expect(vacia).toContainText(textos.empty);
  await expect(cambia.getByRole("alert")).toContainText(textos.timeout);
  pasos.push(await medirTodas(page, "sin datos y error"));
  await capturar("2-sin-datos-y-error");

  // 3. «Intentar de nuevo»: goes back to loading, with a new request.
  await cambia.getByRole("button").click();
  await expect.poll(() => abiertas(page)).toBe(2);
  await expect(cambia.getByRole("status")).toContainText(textos.loading);
  pasos.push(await medirTodas(page, "cargando otra vez"));

  // 4. With data: the one that changes and the one below.
  await responder(page, "cambia", "ok");
  await abajo.scrollIntoViewIfNeeded();
  await responder(page, "abajo", "ok");
  await expect(cambia.getByRole("cell", { name: "Norte" })).toBeVisible();
  await expect(abajo.getByRole("cell", { name: "Norte" })).toBeVisible();
  pasos.push(await medirTodas(page, "con datos"));
  await capturar("3-con-datos");
  return pasos;
}

/**
 * What of its state a cell does not show: the lines of text that go over its edge, and a first line
 * that is cut. Empty, if all are whole.
 */
export function outOfItsCell(page: Page): Promise<string[]> {
  return page.locator("[data-mx-state-slot]").evaluateAll((slots) =>
    slots.flatMap((slot) => {
      const cell = slot.closest("[data-mx-cell]");
      const line = slot.querySelector("p");
      if (!cell || !line) return ["a state without its cell or its text"];
      const [own, room, text] = [cell, slot, line].map((one) => one.getBoundingClientRect());
      if (!own || !room || !text) return [];
      const name = `${cell.getAttribute("data-mx-cell")}, ${Math.round(own.height)} px`;
      const over = text.bottom > own.bottom + 0.5 || text.top < own.top - 0.5;
      const cut = text.bottom > room.bottom + 0.5 || text.top < room.top - 0.5;
      return over || cut ? [`${name}: «${line.textContent}» ${over ? "goes out" : "is cut"}`] : [];
    }),
  );
}

/** Saves a capture in the folder `CAPTURAS_DEL_VISOR` says, if there is one. */
export function capturadorEn(page: Page, prefijo: string): (nombre: string) => Promise<void> {
  const carpeta = process.env.CAPTURAS_DEL_VISOR;
  return async (nombre) => {
    if (!carpeta) return;
    mkdirSync(carpeta, { recursive: true });
    await page.screenshot({ path: path.join(carpeta, `${prefijo}-${nombre}.png`), fullPage: true });
  };
}

/**
 * What the viewer promises: in each state, each cell measures what the grid gives it, and nothing
 * that is below moves when the data arrives.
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
      // It measures what the grid gives it, in each state...
      expect(medida.alto, `alto de «${titulo}» (${paso.estado})`).toBeCloseTo(medida.dado, 1);
      // ...and what is below does not move with respect to when there is already data.
      expect(medida.arriba, `dónde empieza «${titulo}» (${paso.estado})`).toBeCloseTo(
        meta.arriba,
        1,
      );
    }
  }
}
