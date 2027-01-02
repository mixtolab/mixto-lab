/**
 * The filters of a published page as tabs (ADR 0292), in what is used with the keyboard, with the
 * finger and when the data fails: the single-choice list is moved through without choosing on each
 * arrow, the error of a filter is read and retried, and on a phone the range's «Aplicar» is always
 * reachable. The stores and sales are made up.
 */
import { plainColumn } from "@mixto/core";
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { crearPagina, rutaDe } from "./visor";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "fichas_prueba", clave: "clave-inventada-de-fichas-1" };
const PAGINA = "fichas";
const TIENDAS = ["Arce", "Bahía", "Cerro", "Delta", "Estero"] as const;
const DATOS = /\/pages\/[^/]+\/data$/;

type Caja = { x: number; y: number; w: number; h: number };
const caja = (x: number, y: number, w: number, h: number): Caja => ({ x, y, w, h });
const lugar = (escritorio: Caja, filaTelefono: number, alto: number) => ({
  phone: caja(0, filaTelefono, 12, alto),
  tablet: escritorio,
  desktop: escritorio,
});
const escribe = (variable: string) => [{ on: "change", action: "set_variable", variable }];

async function armar(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  const filas = TIENDAS.map((t, i) => `('${t}', date '2026-12-01' + ${i}, ${i + 1})`).join(", ");
  await crearFuente(FUENTE, { ventas: `select * from (values ${filas}) as v(tienda, dia, venta)` });
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select tienda, dia, venta from ventas",
      definition: {
        parameters: [],
        columns: [
          plainColumn("tienda", "text"),
          plainColumn("dia", "date"),
          plainColumn("venta", "integer"),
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
  await crearPagina(
    page,
    id,
    PAGINA,
    [
      {
        id: "periodo",
        type: "control-date-range",
        typeVersion: 1,
        title: "Período",
        layout: lugar(caja(0, 0, 4, 1), 0, 1),
        options: {},
        interactions: escribe("periodo"),
      },
      {
        id: "tienda",
        type: "control-select",
        typeVersion: 1,
        title: "Tienda",
        layout: lugar(caja(4, 0, 4, 1), 1, 1),
        options: {},
        interactions: escribe("tienda"),
        data: {
          dataset: "ventas",
          params: {},
          shape: { groupBy: ["tienda"], sort: [{ field: "tienda", direction: "asc" }] },
          slots: { value: ["tienda"] },
        },
      },
      {
        id: "cifra",
        type: "kpi-card",
        typeVersion: 2,
        title: "Venta",
        layout: lugar(caja(0, 1, 4, 2), 2, 2),
        options: { showChange: false, showGoal: false, showTrend: false },
        data: {
          dataset: "ventas",
          params: {},
          shape: {
            filters: [
              { field: "dia", op: "between", value: { kind: "variable", name: "periodo" } },
              { field: "tienda", op: "eq", value: { kind: "variable", name: "tienda" } },
            ],
            measures: [{ name: "venta", agg: "sum", field: "venta" }],
          },
          slots: { value: ["venta"] },
        },
      },
    ],
    true,
    {
      periodo: { type: "date_range", label: "Período", default: null },
      tienda: { type: "choice", label: "Tienda", default: null },
    },
  );
  return id;
}

/** Seven filters in one bar: more than fit in a line, also on a computer. */
async function armarBarra(page: Page, dataset: string, pestanas: boolean): Promise<void> {
  const nombres = ["uno", "dos", "tres", "cuatro", "cinco", "seis", "siete"];
  await crearPagina(
    page,
    dataset,
    "barra",
    [
      {
        id: "barra",
        type: "filter-bar",
        typeVersion: 1,
        title: "Filtros",
        layout: lugar(caja(0, 0, 12, 1), 0, 1),
        options: {},
      },
      ...nombres.map((nombre, i) => ({
        id: nombre,
        type: "control-select",
        typeVersion: 1,
        title: `Agrupación ${nombre} de tiendas`,
        layout: {
          ...lugar(caja((i % 3) * 4, Math.floor(i / 3), 4, 1), i, 1),
          parent: { widget: "barra", area: "filters" },
        },
        options: {},
        interactions: escribe(nombre),
        data: {
          dataset: "ventas",
          params: {},
          shape: { groupBy: ["tienda"], sort: [{ field: "tienda", direction: "asc" }] },
          slots: { value: ["tienda"] },
        },
      })),
      // Right under the bar, the tabs take it to their own line (ADR 0421).
      ...(pestanas
        ? [
            {
              id: "pestanas",
              type: "tabs",
              typeVersion: 1,
              title: "Pestañas",
              layout: lugar(caja(0, 1, 12, 4), 1, 4),
              options: { tabs: [{ id: "una", label: "Una" }] },
            },
          ]
        : []),
    ],
    true,
    Object.fromEntries(
      nombres.map((n) => [
        n,
        { type: "choice", label: `Agrupación ${n} de tiendas`, default: null },
      ]),
    ),
  );
}

const fichaTienda = (page: Page) => page.getByRole("button", { name: /^Tienda: / });

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

let dataset = "";
test.beforeEach(async ({ page }) => {
  await resetInstallation();
  dataset = await armar(page);
});

for (const [donde, pestanas] of [
  ["en su propia línea", false],
  ["sobre unas pestañas", true],
] as const) {
  test(`los filtros que no caben pasan a otra línea, y en un teléfono se deslizan: ${donde}`, async ({
    page,
  }) => {
    await armarBarra(page, dataset, pestanas);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(rutaDe("barra"));
    const fichas = page.getByRole("button", { name: /^Agrupación / });
    await expect(fichas).toHaveCount(7);
    const cajas = async () =>
      Promise.all((await fichas.all()).map(async (ficha) => (await ficha.boundingBox()) ?? null));
    // All of them are in sight with nothing slid: a mouse has no way to slide a line (ADR 0468).
    for (const caja of await cajas()) {
      expect(caja?.x).toBeGreaterThanOrEqual(0);
      expect((caja?.x ?? 0) + (caja?.width ?? 0)).toBeLessThanOrEqual(1440);
    }
    expect(new Set((await cajas()).map((caja) => Math.round(caja?.y ?? 0))).size).toBe(2);
    await sinDesbordeHorizontal(page, "siete filtros en un computador");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(async () => new Set((await cajas()).map((caja) => Math.round(caja?.y ?? 0))).size)
      .toBe(1);
    await sinDesbordeHorizontal(page, "siete filtros en un teléfono");
    await fichas.last().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });
}

test("con teclado, las flechas recorren la lista de una tienda sin elegir; Enter elige y cierra", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(rutaDe(PAGINA));
  const ficha = fichaTienda(page);
  await expect(ficha).toHaveAccessibleName(`Tienda: ${es.widgets.controls.all}`);
  const pedidos: string[] = [];
  page.on("request", (pedido) => {
    if (DATOS.test(new URL(pedido.url()).pathname)) pedidos.push(pedido.url());
  });
  await ficha.focus();
  await page.keyboard.press("Enter");
  const cuadro = page.getByRole("dialog");
  await expect(cuadro).toBeVisible();
  const todas = cuadro.getByRole("button", { name: es.widgets.controls.all, exact: true });
  await todas.focus();
  // From «Todas» to «Cerro» there are three steps: the box is still open and nothing was asked.
  for (let paso = 0; paso < 3; paso++) await page.keyboard.press("ArrowDown");
  await expect(cuadro.getByRole("button", { name: "Cerro", exact: true })).toBeFocused();
  await expect(cuadro).toBeVisible();
  expect(pedidos).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(cuadro).toBeHidden();
  await expect(ficha).toHaveAccessibleName("Tienda: Cerro");
  await expect.poll(() => pedidos.length).toBeGreaterThan(0);
  // On opening again, the focus reaches the chosen one, and the list is a single Tab stop.
  await ficha.focus();
  await page.keyboard.press("Enter");
  await expect(cuadro.getByRole("button", { name: "Cerro", exact: true })).toBeFocused();
  // Tab does not pass to the next option: the list is a single stop.
  await page.keyboard.press("Tab");
  await expect(cuadro.getByRole("button", { name: "Delta", exact: true })).not.toBeFocused();
});

test("mientras cargan los datos, un filtro ocupa el alto de su ficha: la página no salta", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  let soltar: () => void = () => undefined;
  const espera = new Promise<void>((listo) => {
    soltar = listo;
  });
  await page.route(DATOS, async (ruta) => {
    await espera;
    await ruta.continue();
  });
  await page.goto(rutaDe(PAGINA));
  const celda = page.locator('[data-mx-cell="tienda"]');
  const cifra = page.locator('[data-mx-cell="cifra"]');
  await expect(celda.getByRole("status")).toBeVisible();
  const cargando = { celda: await celda.boundingBox(), cifra: await cifra.boundingBox() };
  soltar();
  await expect(fichaTienda(page)).toBeVisible();
  const conDatos = { celda: await celda.boundingBox(), cifra: await cifra.boundingBox() };
  expect(cargando.celda?.height).toBeCloseTo(conDatos.celda?.height ?? 0, 0);
  expect(cargando.cifra?.y).toBeCloseTo(conDatos.cifra?.y ?? 0, 0);
  await page.unroute(DATOS);
});

test("si fallan los datos, el filtro dice cuál es y su «Intentar de nuevo» se puede tocar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route(DATOS, (ruta) => ruta.fulfill({ status: 500, body: "{}" }));
  await page.goto(rutaDe(PAGINA));
  const celda = page.locator('[data-mx-cell="tienda"]');
  const reintentar = celda.getByRole("button", { name: es.viewer.retry });
  await expect(reintentar).toBeVisible();
  // The filter's name is seen next to its error.
  await expect(celda.getByText("Tienda", { exact: true }).last()).toBeVisible();
  // `trial` checks that the button receives the click: that nothing covers it and that it is not
  // cut off.
  await reintentar.click({ trial: true });
  await page.unroute(DATOS);
  await reintentar.click();
  await expect(fichaTienda(page)).toBeVisible();
});

test("en un teléfono, el cuadro del período cabe en la pantalla y «Aplicar» se alcanza", async ({
  page,
  browser,
}) => {
  await page.goto(rutaDe(PAGINA));
  const sesion = await page.context().storageState();
  for (const pantalla of [
    { width: 390, height: 664 },
    { width: 320, height: 568 },
  ]) {
    const contexto = await browser.newContext({
      locale: "es-ES",
      viewport: pantalla,
      hasTouch: true,
      isMobile: true,
      storageState: sesion,
    });
    const telefono = await contexto.newPage();
    await telefono.goto(rutaDe(PAGINA));
    await telefono.getByRole("button", { name: /^Período: / }).tap();
    const cuadro = telefono.getByRole("dialog");
    await expect(cuadro).toBeVisible();
    const borde = await cuadro.boundingBox();
    expect(borde, "el cuadro del período").not.toBeNull();
    if (borde) expect(borde.y + borde.height).toBeLessThanOrEqual(pantalla.height);
    const dias = cuadro.locator("button[data-day]:not([disabled])");
    await dias.nth(8).tap();
    await dias.nth(10).tap();
    const aplicar = cuadro.getByRole("button", { name: es.widgets.controls.range.apply });
    await aplicar.scrollIntoViewIfNeeded();
    await expect(aplicar).toBeInViewport();
    await aplicar.tap();
    await expect(cuadro).toBeHidden();
    await contexto.close();
  }
});
