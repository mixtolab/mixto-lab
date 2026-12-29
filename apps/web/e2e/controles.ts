/**
 * Lo común del recorrido de resumen a detalle (tarea 17 de F2, ADR 0195), en escritorio y en
 * teléfono. Un lector abre el resumen, elige una región en el control segmentado, toca un
 * indicador de la fila para cambiar la métrica, y toca la tarjeta para abrir el detalle con esa
 * región y esa métrica. Allá quita el filtro con los filtros activos, y con el botón de atrás del
 * navegador vuelve al detalle filtrado y al resumen como lo dejó. Los datos salen de la fuente por
 * la ruta de datos de verdad (ADR 0183). Todo es inventado.
 */
import { plainColumn } from "@mixto/core";
import type { Browser, BrowserContext } from "@playwright/test";
import en from "../messages/en.json" with { type: "json" };
import es from "../messages/es.json" with { type: "json" };
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { MODE_COOKIE } from "../src/lib/mode";
import { sinDesbordeHorizontal } from "./cuenta";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { celda, entrarComoLector, rutaDe } from "./visor";
import { capturadorEn } from "./visor-celda";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "controles_prueba", clave: "clave-inventada-de-controles-1" };
const RESUMEN = "resumen-de-ventas";
const DETALLE = "detalle-de-ventas";

/** Cuatro tiendas inventadas en dos regiones: la venta y los tickets de cada una. */
const TIENDAS = [
  ["Centro", "Norte", 120, 12],
  ["Puerto", "Norte", 80, 9],
  ["Bahía", "Sur", 200, 15],
  ["Lomas", "Sur", 50, 6],
] as const;

const TITULOS = {
  region: "Región",
  fila: "Resumen",
  tarjeta: "Métrica elegida",
  filtros: "Filtros",
  detalle: "Detalle por tienda",
} as const;

/** El nombre de cada indicador de la fila, el que lee el botón. */
const NOMBRES = { venta: "Venta", tickets: "Tickets" } as const;

type Idioma = "es" | "en";
const TEXTOS = { es, en } as const;

async function publicarVentas(page: Page): Promise<string> {
  const filas = TIENDAS.map(([t, r, v, k]) => `('${t}', '${r}', ${v}, ${k})`).join(", ");
  await crearFuente(FUENTE, {
    ventas: `select * from (values ${filas}) as v(tienda, region, venta, tickets)`,
  });
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas por tienda");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas por tienda" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select tienda, region, venta, tickets from ventas",
      definition: {
        parameters: [],
        columns: [
          plainColumn("tienda", "text"),
          plainColumn("region", "text"),
          plainColumn("venta", "integer"),
          plainColumn("tickets", "integer"),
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

/** Las dos variables, iguales en las dos páginas: la región y la métrica. */
const VARIABLES = {
  region: { type: "choice", label: "Región", default: null },
  metrica: {
    type: "field",
    label: "Métrica",
    default: "venta",
    choices: [
      { field: "venta", label: "Venta" },
      { field: "tickets", label: "Tickets" },
    ],
  },
} as const;

const POR_REGION = { field: "region", op: "eq", value: { kind: "variable", name: "region" } };
const MEDIDAS = [
  { name: "venta", agg: "sum", field: "venta" },
  { name: "tickets", agg: "sum", field: "tickets" },
];

type Caja = { x: number; y: number; w: number; h: number };
const lugar = (escritorio: Caja, filaTelefono: number, altoTelefono = escritorio.h) => ({
  phone: { x: 0, y: filaTelefono, w: 12, h: altoTelefono },
  tablet: escritorio,
  desktop: escritorio,
});

async function crearYPublicar(page: Page, slug: string, documento: object): Promise<string> {
  const creada = await page.request.post(`${API}/pages`, {
    data: { name: slug, slug, document: documento },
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
  return cuerpo.page.id;
}

/** El detalle (la venta o los tickets de cada tienda) y el resumen que lo abre. */
async function publicarPaginas(page: Page, dataset: string): Promise<void> {
  const detalle = await crearYPublicar(page, DETALLE, {
    schemaVersion: 1,
    title: "Detalle de ventas",
    datasets: { ventas: { id: dataset } },
    variables: VARIABLES,
    widgets: [
      {
        id: "filtros",
        type: "control-active-filters",
        typeVersion: 1,
        title: TITULOS.filtros,
        layout: lugar({ x: 0, y: 0, w: 12, h: 1 }, 0),
        options: {},
        interactions: [{ on: "clear", action: "clear_variables", variables: ["region"] }],
      },
      {
        id: "detalle",
        type: "x-mixto-prueba-valor",
        typeVersion: 1,
        title: TITULOS.detalle,
        layout: lugar({ x: 0, y: 1, w: 12, h: 3 }, 1),
        options: {},
        data: {
          dataset: "ventas",
          params: {},
          shape: { filters: [POR_REGION], groupBy: ["tienda"], measures: MEDIDAS },
          slots: { values: ["tienda", { kind: "variable", name: "metrica" }] },
        },
      },
    ],
  });
  await crearYPublicar(page, RESUMEN, {
    schemaVersion: 1,
    title: "Resumen de ventas",
    datasets: { ventas: { id: dataset } },
    variables: VARIABLES,
    widgets: [
      {
        id: "region",
        type: "control-segmented",
        typeVersion: 1,
        title: TITULOS.region,
        layout: lugar({ x: 0, y: 0, w: 6, h: 1 }, 0),
        options: { showLabel: false },
        data: {
          dataset: "ventas",
          params: {},
          shape: { groupBy: ["region"], sort: [{ field: "region", direction: "asc" }] },
          slots: { value: ["region"] },
        },
        interactions: [{ on: "change", action: "set_variable", variable: "region" }],
      },
      {
        id: "fila",
        type: "kpi-row",
        typeVersion: 2,
        title: TITULOS.fila,
        layout: lugar({ x: 0, y: 1, w: 12, h: 1 }, 1),
        options: {
          indicators: [{ label: NOMBRES.venta }, { label: NOMBRES.tickets }],
          showChange: false,
        },
        data: {
          dataset: "ventas",
          params: {},
          shape: { filters: [POR_REGION], measures: MEDIDAS },
          slots: { values: ["venta", "tickets"] },
        },
        // La selección cruzada: tocar un indicador cambia la métrica de la tarjeta.
        interactions: [{ on: "select", action: "set_variable", variable: "metrica" }],
      },
      {
        id: "tarjeta",
        type: "kpi-card",
        typeVersion: 2,
        title: TITULOS.tarjeta,
        layout: lugar({ x: 0, y: 2, w: 4, h: 2 }, 2),
        options: { showChange: false, showGoal: false, showTrend: false },
        data: {
          dataset: "ventas",
          params: {},
          shape: { filters: [POR_REGION], measures: MEDIDAS },
          slots: { value: [{ kind: "variable", name: "metrica" }] },
        },
        // La navegación con contexto: la tarjeta abre el detalle con la región y la métrica.
        interactions: [
          {
            on: "select",
            action: "open_page",
            page: detalle,
            pass: {
              region: { kind: "variable", name: "region" },
              metrica: { kind: "variable", name: "metrica" },
            },
          },
        ],
      },
    ],
  });
}

const consulta = (page: Page) => new URL(page.url()).search;

/** La opción del control segmentado (un botón de opción con su texto). */
export const opcion = (page: Page, nombre: string) =>
  celda(page, TITULOS.region).getByRole("radio", { name: nombre, exact: true });

/** El indicador de la fila: un botón con su nombre. */
const indicador = (page: Page, nombre: string) =>
  celda(page, TITULOS.fila).getByRole("button", { name: nombre, exact: true });

/** La cifra de la tarjeta: un botón que empieza por la cifra que se ve. */
export const tarjeta = (page: Page) => celda(page, TITULOS.tarjeta).getByRole("button");

/** Las filas del detalle: cada tienda con su cifra. */
async function detalleMuestra(page: Page, filas: readonly (readonly [string, string])[]) {
  const lugarDetalle = celda(page, TITULOS.detalle);
  await lugarDetalle.scrollIntoViewIfNeeded();
  for (const [tienda, cifra] of filas) {
    await expect(lugarDetalle.getByRole("cell", { name: tienda, exact: true })).toBeVisible();
    await expect(lugarDetalle.getByRole("cell", { name: cifra, exact: true })).toBeVisible();
  }
  await expect(lugarDetalle.getByRole("cell")).toHaveCount(filas.length * 2);
}

/** El resumen como debe verse: la región elegida, la métrica marcada y la cifra de la tarjeta. */
async function resumenMuestra(
  page: Page,
  idioma: Idioma,
  region: string | null,
  metrica: "venta" | "tickets",
  cifras: { venta: string; tickets: string },
) {
  const todas = TEXTOS[idioma].widgets.controls.all;
  await expect(opcion(page, region ?? todas)).toBeChecked();
  await expect(indicador(page, NOMBRES[metrica])).toHaveAttribute("aria-pressed", "true");
  const otra = metrica === "venta" ? "tickets" : "venta";
  await expect(indicador(page, NOMBRES[otra])).toHaveAttribute("aria-pressed", "false");
  for (const nombre of ["venta", "tickets"] as const) {
    await expect(
      celda(page, TITULOS.fila)
        .locator("dd")
        .nth(nombre === "venta" ? 0 : 1),
    ).toContainText(cifras[nombre]);
  }
  await expect(tarjeta(page)).toContainText(cifras[metrica]);
}

async function preferencias(contexto: BrowserContext, url: string, idioma: Idioma, modo: string) {
  await contexto.addCookies([
    { name: cookieName(LOCALE_COOKIE, false), value: idioma, url },
    { name: cookieName(MODE_COOKIE, false), value: modo, url },
  ]);
}

type Aparato = "escritorio" | "telefono";

/** Las capturas de `docs/brand/widgets/controles/`, si se pide la carpeta (`CAPTURAS_DEL_VISOR`). */
async function capturar(page: Page, aparato: Aparato, nombre: string): Promise<void> {
  if (!process.env.CAPTURAS_DEL_VISOR) return;
  const alto = page.viewportSize()?.height ?? 720;
  // Con la ventana del alto de la página, las barras fijas del armazón no tapan el contenido. Los
  // anchos van escritos, los de cada `.spec.ts`: así los lee `scripts/check-page-walks.mjs`.
  const total = await page.evaluate(() => document.documentElement.scrollHeight);
  if (aparato === "telefono") {
    await page.setViewportSize({ width: 390, height: total });
  } else {
    await page.setViewportSize({ width: 1280, height: total });
  }
  await capturadorEn(page, "controles")(nombre);
  if (aparato === "telefono") {
    await page.setViewportSize({ width: 390, height: alto });
  } else {
    await page.setViewportSize({ width: 1280, height: alto });
  }
}

/** Lo que deja listo `prepararResumen`: el lector en el resumen, en español y en claro. */
export interface Preparado {
  readonly beto: Page;
  readonly contexto: BrowserContext;
  /** Las respuestas de la ruta de datos que no fueron 200. */
  readonly errores: string[];
}

/** La instalación, el dataset y las dos páginas publicadas, y el lector en el resumen. */
export async function prepararResumen(
  page: Page,
  browser: Browser,
  viewport: { width: number; height: number },
): Promise<Preparado> {
  await completarPrimerArranque(page);
  const dataset = await publicarVentas(page);
  await publicarPaginas(page, dataset);

  // Beto solo tiene `page.view`: entra por la página, como cualquier lector (ADR 0183).
  const contexto = await browser.newContext({ locale: "es-ES", viewport });
  const beto = await entrarComoLector(page, () => contexto.newPage());
  const errores: string[] = [];
  beto.on("response", (r) => {
    if (/\/pages\/[0-9a-f-]+\/data$/.test(r.url()) && r.status() !== 200) {
      errores.push(`${r.status()} ${r.url()}`);
    }
  });
  await beto.goto(rutaDe(RESUMEN));
  await preferencias(contexto, beto.url(), "es", "light");
  await beto.reload();
  return { beto, contexto, errores };
}

export async function recorrerResumenADetalle(
  page: Page,
  browser: Browser,
  viewport: { width: number; height: number },
  aparato: Aparato,
): Promise<void> {
  const { beto, contexto, errores } = await prepararResumen(page, browser, viewport);

  // 1. Con los valores de la página: todas las regiones, la venta en la tarjeta.
  await resumenMuestra(beto, "es", null, "venta", { venta: "450", tickets: "42" });
  await capturar(beto, aparato, `resumen-${aparato}-light-es`);

  // 2. El control segmentado elige el sur: la fila y la tarjeta se recalculan con él.
  await opcion(beto, "Sur").click();
  await expect.poll(() => consulta(beto)).toContain("v.region=Sur");
  await resumenMuestra(beto, "es", "Sur", "venta", { venta: "250", tickets: "21" });

  // 3. La selección cruzada: tocar los tickets en la fila cambia la métrica de la tarjeta.
  await indicador(beto, NOMBRES.tickets).click();
  await expect.poll(() => consulta(beto)).toContain("v.metrica=tickets");
  await resumenMuestra(beto, "es", "Sur", "tickets", { venta: "250", tickets: "21" });
  await sinDesbordeHorizontal(beto, "el resumen con el sur y los tickets");
  const resumenFiltrado = beto.url();

  // 4. La navegación con contexto: la tarjeta abre el detalle con la región y la métrica.
  await tarjeta(beto).click();
  await expect.poll(() => new URL(beto.url()).pathname).toBe(rutaDe(DETALLE));
  const detalleFiltrado = beto.url();
  expect(new URL(detalleFiltrado).searchParams.get("v.region")).toBe("Sur");
  expect(new URL(detalleFiltrado).searchParams.get("v.metrica")).toBe("tickets");
  await detalleMuestra(beto, [
    ["Bahía", "15"],
    ["Lomas", "6"],
  ]);
  const filtros = celda(beto, TITULOS.filtros);
  await expect(filtros.getByRole("list", { name: es.widgets.controls.active.label })).toContainText(
    "Sur",
  );
  await sinDesbordeHorizontal(beto, "el detalle del sur");
  await capturar(beto, aparato, `detalle-${aparato}-light-es`);

  // 5. Los filtros activos quitan la región: el detalle muestra todas las tiendas.
  await filtros
    .getByRole("button", { name: es.widgets.controls.active.remove.replace("{name}", "Región") })
    .click();
  await expect.poll(() => new URL(beto.url()).searchParams.get("v.region")).toBeNull();
  await expect(filtros).toContainText(es.widgets.controls.active.empty);
  await detalleMuestra(beto, [
    ["Bahía", "15"],
    ["Centro", "12"],
    ["Lomas", "6"],
    ["Puerto", "9"],
  ]);

  // 6. El botón de atrás vuelve al detalle filtrado, y otra vez atrás, al resumen como se dejó.
  await beto.goBack();
  await expect.poll(() => beto.url()).toBe(detalleFiltrado);
  await detalleMuestra(beto, [
    ["Bahía", "15"],
    ["Lomas", "6"],
  ]);
  await beto.goBack();
  await expect.poll(() => beto.url()).toBe(resumenFiltrado);
  await resumenMuestra(beto, "es", "Sur", "tickets", { venta: "250", tickets: "21" });

  // 7. En inglés y en oscuro: los mismos controles, con sus textos; los números, los del espacio.
  await preferencias(contexto, beto.url(), "en", "dark");
  await beto.reload();
  await resumenMuestra(beto, "en", "Sur", "tickets", { venta: "250", tickets: "21" });
  await sinDesbordeHorizontal(beto, "el resumen en inglés");
  await capturar(beto, aparato, `resumen-${aparato}-dark-en`);
  await tarjeta(beto).click();
  await expect.poll(() => new URL(beto.url()).pathname).toBe(rutaDe(DETALLE));
  await expect(
    celda(beto, TITULOS.filtros).getByRole("list", { name: en.widgets.controls.active.label }),
  ).toContainText("Sur");
  await capturar(beto, aparato, `detalle-${aparato}-dark-en`);

  // Las otras dos combinaciones, solo para las capturas: oscuro en español y claro en inglés.
  if (process.env.CAPTURAS_DEL_VISOR) {
    for (const [idioma, modo] of [
      ["es", "dark"],
      ["en", "light"],
    ] as const) {
      await preferencias(contexto, beto.url(), idioma, modo);
      await beto.goto(resumenFiltrado);
      await resumenMuestra(beto, idioma, "Sur", "tickets", { venta: "250", tickets: "21" });
      await capturar(beto, aparato, `resumen-${aparato}-${modo}-${idioma}`);
      await tarjeta(beto).click();
      await expect.poll(() => new URL(beto.url()).pathname).toBe(rutaDe(DETALLE));
      await detalleMuestra(beto, [
        ["Bahía", "15"],
        ["Lomas", "6"],
      ]);
      await capturar(beto, aparato, `detalle-${aparato}-${modo}-${idioma}`);
    }
  }

  // Ninguna petición de datos salió con error.
  expect(errores).toEqual([]);
  await contexto.close();
}

/**
 * Dos controles seguidos, sin esperar al servidor entre uno y otro (revisión del ADR 0195): el
 * segundo cambio se arma sobre el primero, no sobre la página que todavía se ve. Las respuestas de
 * navegación quedan retenidas hasta después del segundo toque: así el caso no depende de cuánto
 * tarde el servidor.
 */
export async function dosCambiosSeguidos(
  page: Page,
  browser: Browser,
  viewport: { width: number; height: number },
): Promise<void> {
  const { beto, contexto, errores } = await prepararResumen(page, browser, viewport);
  await resumenMuestra(beto, "es", null, "venta", { venta: "450", tickets: "42" });

  let soltar = () => {};
  const retenidas = new Promise<void>((listo) => {
    soltar = listo;
  });
  const delResumen = (url: URL) => url.pathname === rutaDe(RESUMEN);
  await beto.route(delResumen, async (route) => {
    if (route.request().headers().rsc === "1") await retenidas;
    await route.continue();
  });
  await opcion(beto, "Sur").click();
  await indicador(beto, NOMBRES.tickets).click();
  soltar();

  await expect.poll(() => consulta(beto)).toContain("v.metrica=tickets");
  expect(new URL(beto.url()).searchParams.get("v.region")).toBe("Sur");
  await resumenMuestra(beto, "es", "Sur", "tickets", { venta: "250", tickets: "21" });
  await beto.unroute(delResumen);
  expect(errores).toEqual([]);
  await contexto.close();
}
