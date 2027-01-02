/**
 * What happened (ADR 0411): with data of a source, the least usual goes first with the drawing that
 * proves it, and everybody else something happened to goes under it; choosing one tells it and
 * filters the page; what each time is, and so what the sentences say, is chosen in its panel; and
 * one made before keeps its lines.
 */
import { plainColumn } from "@mixto/core";
import type { Locator } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { chartLook, drawnPage, openTool } from "./page-editor";
import { celda, crearPagina } from "./visor";

test.use({ viewport: { width: 1440, height: 900 } });

const API = `/api/w/${ESPACIO.direccion}`;
const SOURCE: Fuente = { nombre: "findings_prueba", clave: "clave-inventada-de-novedades-1" };
const t = es.pages.panel;
const editor = es.pages.editor;
const w = es.widgets.findings;

test.beforeEach(async () => {
  await resetInstallation();
});
test.afterAll(async () => {
  await borrarFuente(SOURCE);
});

/**
 * Four libraries, twelve months that are over: fewer rows than the walks let a page ask for. Each one
 * goes up and down by a few loans, and in the last month the first has never lent as many, the
 * second as few, and the third brings nothing.
 */
const LIBRARIES = `select 'Sala ' || n as sala,
  (date '2025-05-01' + make_interval(months => m))::date as mes,
  100 * n + 4 * ((m + n) % 2) + case when m < 11 then 0 when n = 1 then 60 when n = 2 then -70 else 0 end
    as prestamos,
  100 * n + 1 as meta
  from generate_series(1, 4) as n, generate_series(0, 11) as m
  where not (n = 3 and m = 11)`;

async function prepare(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  await crearFuente(SOURCE, { salas: LIBRARIES });
  const connection = await conectarFuente(page.request, SOURCE, "Bibliotecas");
  const created = await page.request.post(`${API}/datasets`, {
    data: { connectionId: connection, name: "Salas" },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const draft = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select sala, mes, prestamos, meta from salas",
      definition: {
        parameters: [],
        columns: [
          plainColumn("sala", "text"),
          plainColumn("mes", "date"),
          { ...plainColumn("prestamos", "integer"), label: "Préstamos" },
          { ...plainColumn("meta", "integer"), label: "Meta" },
        ],
        references: [],
        summaryOf: null,
      },
      expectedRevision: 1,
    },
  });
  expect(draft.status(), await draft.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
  return id;
}

const box = (y: number, h: number) => {
  const all = { x: 0, y, w: 12, h };
  // On a phone what is told goes over the drawing: it needs two more.
  return { phone: { ...all, y: y * 2, h: h + 2 }, tablet: all, desktop: all };
};
const sum = (field: string) => ({ name: field, agg: "sum", field });
const findings = (options: object, { typeVersion = 2, goal = false, more = {} } = {}) => ({
  id: "findings",
  type: "findings",
  typeVersion,
  title: "Novedades",
  layout: box(0, 5),
  options,
  data: {
    dataset: "ventas",
    params: {},
    shape: {
      groupBy: ["sala", "mes"],
      measures: [sum("prestamos"), ...(goal ? [sum("meta")] : [])],
      sort: [{ field: "mes", direction: "asc" }],
    },
    slots: {
      member: ["sala"],
      axis: ["mes"],
      value: ["prestamos"],
      ...(goal ? { goal: ["meta"] } : {}),
    },
  },
  ...more,
});

/** The library that is chosen in the list filters the table under it. */
const CHOSEN = {
  interactions: [
    {
      on: "select",
      action: "set_variable",
      variable: "sala",
      from: { kind: "point", field: "sala" },
    },
  ],
};
const TABLE = {
  id: "table",
  type: "table",
  typeVersion: 1,
  title: "Detalle",
  layout: box(5, 5),
  options: {},
  data: {
    dataset: "ventas",
    params: {},
    shape: {
      filters: [{ field: "sala", op: "eq", value: { kind: "variable", name: "sala" } }],
      groupBy: ["sala"],
      measures: [sum("prestamos")],
    },
    slots: { columns: ["sala", "prestamos"] },
  },
};
const VARIABLES = { sala: { type: "choice", label: "Sala", default: null } };

const chosenIn = (page: Page) => new URL(page.url()).searchParams.get("v.sala");
const front = (piece: Locator) => piece.locator("[data-findings-front]");
const drawing = (piece: Locator) => piece.getByRole("button", { name: /Préstamos, 12 meses$/ });
const rowOf = (piece: Locator, name: string) =>
  piece.locator("[data-findings-list]").getByRole("button", { name, exact: true });

async function openPage(page: Page) {
  const dataset = await prepare(page);
  await crearPagina(
    page,
    dataset,
    "salas",
    [findings({}, { more: CHOSEN }), TABLE],
    true,
    VARIABLES,
  );
  await page.goto(`/w/${ESPACIO.direccion}/p/salas`);
  const piece = celda(page, "Novedades");
  await expect(drawing(piece)).toBeVisible();
  return { piece, table: celda(page, "Detalle") };
}

test("the least usual goes first with its proof, and choosing another tells it and filters the page", async ({
  page,
}) => {
  const { piece, table } = await openPage(page);
  // The one that brought nothing: nothing else matters as much.
  await expect(front(piece)).toContainText("Sala 3");
  await expect(front(piece)).toContainText("No trae su dato de abril");
  await expect(piece).toContainText("abril de 2026");
  await expect(piece).toContainText("sin Sala 3");
  await expect(piece.locator("[data-findings-quiet]")).toContainText("sin novedad");
  await expect(table.getByRole("row")).toHaveCount(5);

  await rowOf(piece, "Sala 1").click();
  await expect(front(piece)).toContainText("Lo más alto de estos 12 meses");
  await expect(front(piece)).toContainText("frente a marzo");
  await expect(piece.locator("[data-findings-window]")).toHaveCount(1);
  await expect(rowOf(piece, "Sala 1")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => chosenIn(page)).toBe("Sala 1");
  await expect(table.getByRole("row")).toHaveCount(2);

  // What else happened to it has its own proof, with the same one chosen.
  await front(piece)
    .getByRole("button", { name: /^Su mayor subida/ })
    .click();
  await expect(front(piece)).toContainText("Lo más alto de estos 12 meses");
  await expect.poll(() => chosenIn(page)).toBe("Sala 1");

  const at = await drawing(piece).boundingBox();
  if (!at) throw new Error("The drawing is not in sight.");
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  const card = page.locator("[data-findings-card]");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Préstamos");
  await expect(card).toContainText(w.median);
});

test("without a mouse it goes from date to date and says each one aloud", async ({ page }) => {
  const { piece } = await openPage(page);
  await rowOf(piece, "Sala 2").press("Enter");
  await expect(front(piece)).toContainText("Lo más bajo de estos 12 meses");
  await drawing(piece).focus();
  await page.keyboard.press("End");
  const aloud = piece.locator("[aria-live=polite]");
  await expect(aloud).toContainText("abril de 2026");
  await page.keyboard.press("ArrowLeft");
  await expect(aloud).toContainText("marzo de 2026");
  await expect(page.locator("[data-findings-card]")).toBeVisible();
  await page.keyboard.press("Home");
  await expect(aloud).toContainText("mayo de 2025");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-findings-card]")).toHaveCount(0);
});

test("what each time is, and what is told, are chosen on the page, and stay", async ({ page }) => {
  const dataset = await prepare(page);
  const { pageId } = await crearPagina(page, dataset, "salas", [findings({})]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const piece = drawnPage(page).getByRole("region", { name: "Novedades" });
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Novedades") })
    .press("Enter");
  await openTool(page, es.pages.strip.look);
  const panel = chartLook(page, "Lo que pasó");
  await expect(panel).toBeVisible();
  // Nothing of it is left in the code.
  await expect(panel.getByRole("button", { name: t.seeCode })).toHaveCount(0);
  const open = async (name: string) => {
    const section = panel.getByRole("button", { name, exact: true });
    if ((await section.getAttribute("aria-expanded")) === "false") await section.click();
  };
  await expect(front(piece)).toContainText("No trae su dato de abril");

  await open("Qué se mira");
  await panel
    .getByRole("combobox", { name: "Cada vez es", exact: true })
    .selectOption({ label: "Cada trimestre" });
  // Each quarter adds up its months. Three whole ones are too few, and it says so in quarters.
  await expect(piece).toContainText("ene – mar 2026");
  await expect(piece).toContainText("Con 3 trimestres todavía no se sabe qué es lo común");
  await expect(piece).not.toContainText(/\d+ meses/);
  await open("Gráfico");
  await panel.getByRole("switch", { name: "Líneas de fondo", exact: true }).click();
  await open("Total");
  await panel.getByRole("textbox", { name: "Nombre", exact: true }).fill("Toda la red");
  await expect(piece.getByText("Toda la red").first()).toBeVisible();

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(piece.getByText("Toda la red").first()).toBeVisible();
  await expect(piece).toContainText("Con 3 trimestres");
});

/** The same over a model, with a month chosen above: there is nothing before it in what is asked. */
async function prepareModel(
  page: Page,
  dataset: string,
  grain: "month" | "day" = "month",
): Promise<string> {
  const created = await page.request.post(`${API}/models`, { data: { name: `Red ${grain}` } });
  expect(created.status(), await created.text()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const open = await page.request.get(`${API}/models/${id}/draft`);
  const { revision } = (await open.json()) as { revision: number };
  const document = {
    schemaVersion: 3,
    tables: {
      salas: {
        datasetId: dataset,
        kind: "rows",
        date: { column: "mes", kind: "local", grain },
      },
    },
    relations: {},
    dimensions: { sala: { table: "salas", column: "sala", label: "Sala" } },
    hierarchies: {},
    measures: {
      prestamos: {
        table: "salas",
        label: "Préstamos",
        value: { kind: "aggregate", agg: "sum", column: "prestamos" },
      },
    },
    time: {
      dimension: "fecha",
      label: "Fecha",
      zone: "UTC",
      weekStart: 1,
      yearStartMonth: 1,
    },
    openTables: [],
  };
  const draft = await page.request.put(`${API}/models/${id}/draft`, {
    data: { document, expectedRevision: revision },
  });
  expect(draft.status(), await draft.text()).toBe(200);
  const version = await page.request.post(`${API}/models/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status(), await version.text()).toBe(201);
  return id;
}

/** A page over the model that looks at the days chosen, with the piece looking eleven months before. */
async function pageOf(page: Page, model: string, slug: string, from: string, to: string) {
  const period = { kind: "variable", name: "periodo" };
  const created = await page.request.post(`${API}/pages`, {
    data: {
      name: "Red",
      slug,
      document: {
        schemaVersion: 9,
        title: "Red",
        datasets: {},
        models: { red: { id: model } },
        measures: {},
        variables: {
          periodo: {
            type: "date_range",
            label: "Periodo",
            default: { kind: "fixed", from, to },
          },
        },
        widgets: [
          {
            id: "findings",
            type: "findings",
            typeVersion: 2,
            title: "Novedades",
            layout: box(0, 5),
            options: {},
            modelData: {
              model: "red",
              measures: ["prestamos"],
              by: [{ dimension: "sala" }, { dimension: "fecha", level: "month" }],
              filters: [{ field: "fecha", op: "between", value: period }],
              before: { amount: 11 },
              slots: { member: ["sala"], axis: ["fecha"], value: ["prestamos"] },
            },
          },
        ],
      },
    },
  });
  const body = (await created.json()) as {
    page: { id: string };
    version: { id: string };
    check: { problems: unknown[] };
  };
  expect(created.status(), JSON.stringify(body)).toBe(201);
  expect(body.check.problems).toEqual([]);
  const published = await page.request.post(
    `${API}/pages/${body.page.id}/versions/${body.version.id}/publish`,
    { data: {} },
  );
  expect(published.status(), await published.text()).toBe(200);
  await page.goto(`/w/${ESPACIO.direccion}/p/${slug}`);
  return celda(page, "Novedades");
}

test("with a month chosen it still says since when, and tells only what is of that month", async ({
  page,
}) => {
  const dataset = await prepare(page);
  const model = await prepareModel(page, dataset);
  const piece = await pageOf(page, model, "abril", "2026-04-01", "2026-04-30");
  await expect(piece).toContainText("abril de 2026");
  await rowOf(piece, "Sala 1").click();
  await expect(front(piece)).toContainText("Lo más alto de estos 12 meses");
  await expect(front(piece)).toContainText("frente a marzo");

  // Half of it, which only a table with its days can say: its figure is seen, and it is not told
  // against whole months.
  const byDay = await prepareModel(page, dataset, "day");
  const half = await pageOf(page, byDay, "medio", "2026-04-01", "2026-04-15");
  await expect(half).toContainText("abril de 2026");
  await expect(half).toContainText("El período va incompleto: no se compara con lo anterior");
  await expect(half).not.toContainText(/marzo|Lo más alto/);

  // A table with a piece of data a month does not have that half: it says what can be chosen.
  const split = await pageOf(page, model, "partido", "2026-04-01", "2026-04-15");
  await expect(split).toContainText("Estos datos vienen por mes");
  await expect(split).toContainText("Elige meses completos");
  await expect(split.getByRole("button", { name: "Intentar de nuevo" })).toHaveCount(0);

  // Nothing came of it, and the month before is not told in its place.
  const none = await pageOf(page, model, "mayo", "2026-05-01", "2026-05-31");
  await expect(none).toContainText("No hay nada que mirar con estos filtros");
  await expect(none).not.toContainText(/abril|Lo más alto/);
});

test("one made before keeps a line for each one, about its goal", async ({ page }) => {
  const dataset = await prepare(page);
  await crearPagina(page, dataset, "salas", [findings({}, { typeVersion: 1, goal: true })]);
  await page.goto(`/w/${ESPACIO.direccion}/p/salas`);
  const piece = celda(page, "Novedades");
  await expect(piece.getByRole("listitem")).toHaveCount(3);
  await expect(piece).toContainText(/%/);
  // It had neither a drawing nor those with nothing new, and it does not start having them.
  await expect(piece.locator("[data-findings-plot]")).toHaveCount(0);
  await expect(piece).not.toContainText("sin novedad");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("a finger tells another one, and what a date was", async ({ page }) => {
    const { piece } = await openPage(page);
    await sinDesbordeHorizontal(page, "salas");
    await rowOf(piece, "Sala 1").tap();
    await expect(front(piece)).toContainText("Lo más alto de estos 12 meses");
    const at = await drawing(piece).boundingBox();
    if (!at) throw new Error("The drawing is not in sight.");
    await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    const card = page.locator("[data-findings-card]");
    await expect(card).toBeVisible();
    const over = await card.boundingBox();
    if (!over) throw new Error("The card is not in sight.");
    expect(over.x).toBeGreaterThanOrEqual(0);
    expect(over.x + over.width).toBeLessThanOrEqual(390);
  });
});
