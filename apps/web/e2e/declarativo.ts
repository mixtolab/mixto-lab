/**
 * What is common to the declarative chart walkthroughs (task 16 of F2, ADR 0210): over the
 * sales-by-day dataset of the series widgets, a page with two valid specifications (a line with an
 * area and its marks; stacked bars) and two that cannot be drawn with what arrives (one layer too
 * many; a stack that mixes classes). The valid ones are drawn; the others say in their cell which
 * field fails and why, in the screen's language. Everything is made up.
 */
import { createTranslator } from "next-intl";
import { expect, type Page } from "./fixtures";
import { ESPACIO } from "./helpers";
import { celda, coloresDelLienzo, resumen } from "./series";

type Caja = { x: number; y: number; w: number; h: number };
const caja = (x: number, y: number, w: number, h = 3): Caja => ({ x, y, w, h });
const suma = (name: string) => ({ name, agg: "sum", field: name }) as const;

const declarativo = (
  id: string,
  title: string,
  options: object,
  data: object,
  escritorio: Caja,
  telefono: Caja,
) => ({
  id,
  type: "declarative-chart",
  typeVersion: 1,
  title,
  layout: { phone: telefono, tablet: escritorio, desktop: escritorio },
  options,
  data: { dataset: "ventas", params: {}, ...data },
});

const POR_DIA = {
  groupBy: ["dia"],
  measures: [suma("venta"), suma("costo")],
  sort: [{ field: "dia", direction: "asc" }],
};
const POR_REGION = {
  groupBy: ["region"],
  measures: [suma("venta"), suma("costo")],
  sort: [{ field: "region", direction: "asc" }],
};

export const TITULOS = {
  linea: "Venta y costo por día",
  pila: "Venta y costo apilados por región",
  sobra: "Una capa de más",
  mezcla: "Una pila que mezcla clases",
} as const;

/**
 * The page: on top the two valid ones, below the two that are not drawn. On desktop, six columns of
 * twelve each; on a phone, full width and one below another.
 */
export const WIDGETS_DECLARATIVOS = [
  declarativo(
    "linea",
    TITULOS.linea,
    {
      layers: [
        { kind: "line", name: "Venta" },
        { kind: "area", name: "Costo" },
      ],
      references: [{ label: "Meta", kind: "value", value: 20000 }],
      annotations: [{ label: "Récord", at: "2026-03-09", series: 0 }],
    },
    { shape: POR_DIA, slots: { axis: ["dia"], values: ["venta", "costo"] } },
    caja(0, 0, 6),
    caja(0, 0, 12),
  ),
  declarativo(
    "pila",
    TITULOS.pila,
    {
      layers: [
        { kind: "bar", name: "Venta", stack: "total" },
        { kind: "bar", name: "Costo", stack: "total" },
      ],
    },
    { shape: POR_REGION, slots: { axis: ["region"], values: ["venta", "costo"] } },
    caja(6, 0, 6),
    caja(0, 3, 12),
  ),
  declarativo(
    "sobra",
    TITULOS.sobra,
    {
      layers: [
        { kind: "line", name: "Venta" },
        { kind: "line", name: "Costo" },
      ],
    },
    { shape: POR_DIA, slots: { axis: ["dia"], values: ["venta"] } },
    caja(0, 3, 6),
    caja(0, 6, 12),
  ),
  declarativo(
    "mezcla",
    TITULOS.mezcla,
    {
      layers: [
        { kind: "area", name: "Venta", stack: "total" },
        { kind: "bar", name: "Costo", stack: "total" },
      ],
    },
    { shape: POR_REGION, slots: { axis: ["region"], values: ["venta", "costo"] } },
    caja(6, 3, 6),
    caja(0, 9, 12),
  ),
];

/**
 * Texts named like keys of `Object.prototype` in the names, the stack and the marks. The schema
 * accepts them like any text; the chart layer draws them without touching the page (ADR 0218).
 */
export const NOMBRES_RAROS = ["__proto__", "hasOwnProperty"] as const;
export const TITULO_RAROS = "Nombres que chocan con el lenguaje";
export const WIDGETS_CON_NOMBRES_RAROS = [
  declarativo(
    "raros",
    TITULO_RAROS,
    {
      layers: NOMBRES_RAROS.map((name) => ({ kind: "bar", name, stack: "constructor" })),
      references: [{ label: "toString", kind: "average" }],
      annotations: [{ label: "__proto__", at: "Centro", series: 0 }],
    },
    { shape: POR_REGION, slots: { axis: ["region"], values: ["venta", "costo"] } },
    caja(0, 0, 12),
    caja(0, 0, 12),
  ),
];

/** The chart is drawn, the tooltip opens and no object of the browser tab is left changed. */
export async function comprobarNombresRaros(page: Page): Promise<void> {
  const caja = celda(page, TITULO_RAROS);
  await expect(caja.getByRole("listitem")).toHaveText([...NOMBRES_RAROS]);
  await expect.poll(() => coloresDelLienzo(page, TITULO_RAROS)).toBeGreaterThan(3);
  await caja.locator("[data-chart] canvas").first().hover();
  await expect(caja.getByRole("alert")).toHaveCount(0);
  const heredado = await page.evaluate(() => {
    const keys: string[] = [];
    for (const key in {}) keys.push(key);
    return { keys, object: Object.keys(Object) };
  });
  expect(heredado).toEqual({ keys: [], object: [] });
}

/** The app texts in each language, read from the keys: none is copied here. */
async function traductor(idioma: "es" | "en") {
  const { default: messages } = await import(`../messages/${idioma}.json`, {
    with: { type: "json" },
  });
  return createTranslator({ locale: idioma, messages, namespace: "widgets.declarativeChart" });
}

/**
 * The two valid ones are drawn with their legend and their numbers written with the workspace
 * language (`es`); the two invalid ones show the catalog's error state with the field and the why,
 * and do not draw.
 */
export async function comprobarDeclarativos(page: Page, idioma: "es" | "en"): Promise<void> {
  const t = await traductor(idioma);

  for (const titulo of [TITULOS.linea, TITULOS.pila]) {
    const caja = celda(page, titulo);
    await caja.scrollIntoViewIfNeeded();
    await expect(
      caja.getByRole("figure", { name: t("label", { series: "Venta, Costo" }), exact: true }),
    ).toBeVisible();
    await expect(caja.getByRole("listitem")).toHaveText(["Venta", "Costo"]);
    await expect.poll(() => coloresDelLienzo(page, titulo)).toBeGreaterThan(3);
    await expect(caja.getByRole("alert")).toHaveCount(0);
  }
  // The sale of day 9 (19.600) and the Centro stack (sales 48.000, cost 37.000), written in `es`.
  await expect.poll(() => resumen(page, TITULOS.linea)).toContain("19.600");
  await expect.poll(() => resumen(page, TITULOS.pila)).toContain("48.000");
  expect(await resumen(page, TITULOS.pila)).toContain("37.000");

  for (const [titulo, cuerpo] of [
    [TITULOS.sobra, t("problems.layers_mismatch", { field: "/layers", layers: 2, columns: 1 })],
    [TITULOS.mezcla, t("problems.mixed_stack", { field: "/layers/1/stack", stack: "total" })],
  ] as const) {
    const caja = celda(page, titulo);
    await caja.scrollIntoViewIfNeeded();
    const aviso = caja.getByRole("alert");
    await expect(aviso).toBeVisible();
    await expect(aviso.getByText(t("problemTitle"), { exact: true })).toBeVisible();
    await expect(aviso.getByText(cuerpo, { exact: true })).toBeVisible();
    await expect(caja.locator("[data-chart]")).toHaveCount(0);
  }
}

/**
 * What can never be drawn does not reach the viewer: a specification with a formatter (a library
 * function written as text) is saved as a draft with its problem, the path and the reason of the
 * page document, and publishing it is refused with the same problem (ADR 0157 and 0159: a draft
 * with problems is saved; publishing demands the whole page).
 */
export async function comprobarRechazoAlPublicar(page: Page, datasetId: string): Promise<void> {
  const [primero] = WIDGETS_DECLARATIVOS;
  if (!primero) throw new Error("La página de prueba no trae widgets");
  const conFormateador = {
    ...primero,
    options: { ...primero.options, formatter: "function (v) { return v; }" },
  };
  const problema = expect.objectContaining({
    path: "/widgets/0/options/formatter",
    reason: "unknown_key",
  });
  const creada = await page.request.post(`/api/w/${ESPACIO.direccion}/pages`, {
    data: {
      name: "Página con formateador",
      slug: "con-formateador",
      document: {
        schemaVersion: 1,
        title: "Ventas de prueba",
        datasets: { ventas: { id: datasetId } },
        variables: {},
        widgets: [conFormateador],
      },
    },
  });
  expect(creada.status()).toBe(201);
  const cuerpo = (await creada.json()) as {
    page: { id: string };
    version: { id: string };
    check: { publishable: boolean; problems: unknown[] };
  };
  expect(cuerpo.check.publishable).toBe(false);
  expect(cuerpo.check.problems).toContainEqual(problema);
  const publicada = await page.request.post(
    `/api/w/${ESPACIO.direccion}/pages/${cuerpo.page.id}/versions/${cuerpo.version.id}/publish`,
    { data: {} },
  );
  expect(publicada.status()).toBe(400);
  const negada = (await publicada.json()) as {
    error: { details: { reason: string; problems: unknown[] } };
  };
  expect(negada.error.details.reason).toBe("page_not_publishable");
  expect(negada.error.details.problems).toContainEqual(problema);
}

/** Saves a capture in the folder `CAPTURAS_DEL_DECLARATIVO` says, if there is one. */
export async function capturar(page: Page, nombre: string): Promise<void> {
  const carpeta = process.env.CAPTURAS_DEL_DECLARATIVO;
  if (!carpeta) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${carpeta}/${nombre}.png`, fullPage: true });
}
