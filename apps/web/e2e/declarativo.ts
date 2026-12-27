/**
 * Lo común de los recorridos del gráfico declarativo (tarea 16 de F2, ADR 0210): sobre el dataset
 * de ventas por día de los widgets de series, una página con dos especificaciones válidas (una línea
 * con un área y sus marcas; barras apiladas) y dos que no se pueden dibujar con lo que llega (una
 * capa de más; una pila que mezcla clases). Las válidas se dibujan; las otras dicen en su celda qué
 * campo falla y por qué, en el idioma de la pantalla. Todo es inventado.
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
 * La página: arriba las dos válidas, abajo las dos que no se dibujan. En escritorio, seis columnas
 * de doce cada una; en teléfono, a lo ancho y una debajo de otra.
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
 * Textos que se llaman como claves de `Object.prototype` en los nombres, la pila y las marcas. El
 * esquema los acepta como cualquier texto; la capa de gráficos los dibuja sin tocar la página
 * (ADR 0218).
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

/** El gráfico se dibuja, el aviso se abre y ningún objeto de la pestaña queda cambiado. */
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

/** Los textos de la app en cada idioma, leídos de las claves: aquí no se copia ninguno. */
async function traductor(idioma: "es" | "en") {
  const { default: messages } = await import(`../messages/${idioma}.json`, {
    with: { type: "json" },
  });
  return createTranslator({ locale: idioma, messages, namespace: "widgets.declarativeChart" });
}

/**
 * Las dos válidas se dibujan con su leyenda y sus números escritos con el idioma del espacio (`es`);
 * las dos inválidas muestran el estado de error del catálogo con el campo y el porqué, y no dibujan.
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
  // La venta del día 9 (19.600) y la pila del Centro (venta 48.000, costo 37.000), escritas en `es`.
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
 * Lo que no se puede dibujar nunca no llega al visor: una especificación con un formateador (una
 * función de la librería escrita como texto) se guarda como borrador con su problema, la ruta y la
 * razón del documento de página, y publicarla se niega con el mismo problema (ADR 0157 y 0159: un
 * borrador con problemas se guarda; publicar exige la página entera).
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

/** Guarda una captura en la carpeta que diga `CAPTURAS_DEL_DECLARATIVO`, si la hay. */
export async function capturar(page: Page, nombre: string): Promise<void> {
  const carpeta = process.env.CAPTURAS_DEL_DECLARATIVO;
  if (!carpeta) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${carpeta}/${nombre}.png`, fullPage: true });
}
