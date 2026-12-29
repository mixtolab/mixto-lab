/**
 * An average and a ratio without chosen decimals are written short in the row, the card and the
 * table, and a long figure, as the source brings it, does not go out of its cell (ADR 0261). The
 * data is made up and calculated by the server: nothing of the data route is replaced.
 */
import { plainColumn } from "@mixto/core";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { crearPagina, rutaDe } from "./visor";

const API = `/api/w/${ESPACIO.direccion}`;
/**
 * How a number with many digits that comes from no calculation of the engine arrives from the
 * source.
 */
const LARGO = "123456789012.123456789012345678";

test.beforeEach(async () => {
  await resetInstallation();
});

async function preparar(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  const fuente = { nombre: "promedios_prueba", clave: "clave-inventada-de-promedios-1" };
  await crearFuente(fuente, {
    ventas: `select (array['norte','sur','este'])[1 + n % 3] as grupo, 15100 + (n * 37) % 181 as venta, 7 + n % 5 as cajas, ${LARGO}::numeric as largo from generate_series(1, 168) as n`,
  });
  const conexion = await conectarFuente(page.request, fuente, "Promedios");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select grupo, venta, cajas, largo from ventas",
      definition: {
        parameters: [],
        columns: [
          plainColumn("grupo", "text"),
          plainColumn("venta", "integer"),
          plainColumn("cajas", "integer"),
          plainColumn("largo", "decimal"),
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

const promedio = (name: string, field: string) => ({ name, agg: "avg", field }) as const;
const suma = (name: string, field: string) => ({ name, agg: "sum", field }) as const;

function widget(
  id: string,
  type: string,
  x: number,
  y: number,
  w: number,
  data: object,
  options: object = {},
) {
  const caja = { x, y, w, h: 3 };
  return {
    id,
    type,
    typeVersion: 1,
    title: id,
    layout: { phone: { x: 0, y: y * 12 + x, w: 12, h: 3 }, tablet: caja, desktop: caja },
    options,
    data: { dataset: "ventas", params: {}, ...data },
  };
}

const WIDGETS = [
  // Without abbreviating: the long sum is seen whole.
  widget(
    "fila",
    "kpi-row",
    0,
    0,
    6,
    {
      shape: {
        measures: [promedio("venta", "venta"), promedio("cajas", "cajas"), suma("largo", "largo")],
      },
      slots: { values: ["venta", "cajas", "largo"], against: ["venta", "cajas", "largo"] },
    },
    { abbreviate: "never" },
  ),
  widget("tarjeta", "kpi-card", 6, 0, 3, {
    shape: { measures: [promedio("venta", "venta")] },
    slots: { value: ["venta"] },
  }),
  widget("razon", "kpi-card", 9, 0, 3, {
    shape: {
      measures: [suma("venta", "venta"), suma("cajas", "cajas")],
      calculated: [{ op: "ratio", name: "razon", numerator: "venta", denominator: "cajas" }],
    },
    slots: { value: ["razon"] },
  }),
  widget("tabla", "table", 0, 3, 12, {
    shape: { groupBy: ["grupo"], measures: [promedio("venta", "venta")] },
    slots: { columns: ["grupo", "venta"] },
  }),
];

/** The texts whose right edge passes that of their KPI or, outside the row, that of their cell. */
const salidos = (page: Page, title: string) =>
  page.getByRole("region", { name: title, exact: true }).evaluate((cell) => {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const out: string[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const column = node.parentElement?.closest("dl > div") ?? cell;
      const edge = column.getBoundingClientRect().right + 0.5;
      const range = document.createRange();
      range.selectNodeContents(node);
      // What is only for the screen reader measures one dot and is not seen.
      if (node.parentElement?.closest(".sr-only")) continue;
      if ([...range.getClientRects()].some((rect) => rect.right > edge)) {
        out.push(node.textContent ?? "");
      }
    }
    return out;
  });

/** The same at both widths. */
async function comprobar(page: Page): Promise<void> {
  await page.goto(rutaDe("promedios"));
  for (const title of ["fila", "tarjeta", "razon", "tabla"]) {
    const cell = page.getByRole("region", { name: title, exact: true });
    await cell.scrollIntoViewIfNeeded();
    // Comma and at most two digits behind.
    await expect(
      cell
        .getByText(/\d,\d{1,2}(?!\d)/)
        .filter({ visible: true })
        .first(),
    ).toBeVisible();
  }
  for (const title of ["tarjeta", "razon", "tabla"]) {
    const text = await page.getByRole("region", { name: title, exact: true }).innerText();
    expect(text, title).not.toMatch(/,\d{3}/);
  }
  // The sum of a source column is not a division: it goes whole, and broken into lines.
  await expect(page.getByRole("region", { name: "fila", exact: true })).toContainText(/\d,\d{9}/);
  expect(await salidos(page, "fila")).toEqual([]);
  expect(await salidos(page, "tarjeta")).toEqual([]);
}

test("los promedios y las razones salen cortos, y una cifra larga no se sale de su celda", async ({
  page,
}) => {
  const dataset = await preparar(page);
  await crearPagina(page, dataset, "promedios", WIDGETS);
  await page.setViewportSize({ width: 1280, height: 800 });
  await comprobar(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await comprobar(page);
});
