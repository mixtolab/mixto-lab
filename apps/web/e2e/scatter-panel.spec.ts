/**
 * A scatter says what goes out of the usual (ADR 0413): with data of a source, those that do have
 * their name and their figure in the drawing and in the list; choosing one, with the mouse, a finger
 * or the keyboard, filters the page; how wide the usual is and what is told apart are chosen in its
 * panel; and one made before keeps its quadrants.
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
const SOURCE: Fuente = { nombre: "scatter_prueba", clave: "clave-inventada-de-dispersion-1" };
const t = es.pages.panel;
const editor = es.pages.editor;
const w = es.widgets.scatter;

test.beforeEach(async () => {
  await resetInstallation();
});
test.afterAll(async () => {
  await borrarFuente(SOURCE);
});

/** How a text of the app is with what goes in it. */
const said = (text: string, values: Readonly<Record<string, string>>) =>
  Object.entries(values).reduce((all, [name, value]) => all.replace(`{${name}}`, value), text);

/**
 * Forty-four libraries of two kinds: the more loans, the more returns. The 12 has many more than
 * expected and the 30 many less; one has no returns.
 */
const LIBRARIES = `select 'Sala ' || lpad(n::text, 2, '0') as sala,
  (array['Barrio','Centro'])[1 + n % 2] as tipo,
  100 * n + (n * 37) % 90 as prestamos,
  case when n = 44 then null
    else 50 * n + (n * 53) % 110 + case n when 12 then 900 when 30 then -800 else 0 end
  end as devueltos
  from generate_series(1, 44) as n`;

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
      query: "select sala, tipo, prestamos, devueltos from salas",
      definition: {
        parameters: [],
        columns: [
          plainColumn("sala", "text"),
          plainColumn("tipo", "text"),
          { ...plainColumn("prestamos", "integer"), label: "Préstamos" },
          { ...plainColumn("devueltos", "integer"), label: "Devueltos" },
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
  return { phone: all, tablet: all, desktop: all };
};
const MEASURES = ["prestamos", "devueltos"].map((field) => ({ name: field, agg: "sum", field }));
const scatter = (options: object, { typeVersion = 2, more = {} } = {}) => ({
  id: "scatter",
  type: "scatter",
  typeVersion,
  title: "Salas",
  layout: box(0, 6),
  options,
  data: {
    dataset: "ventas",
    params: {},
    shape: { groupBy: ["sala", "tipo"], measures: MEASURES },
    slots: { x: ["prestamos"], y: ["devueltos"], label: ["sala"], group: ["tipo"] },
  },
  ...more,
});

/** The library that is chosen in the drawing filters the table beside it. */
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
  layout: box(6, 5),
  options: {},
  data: {
    dataset: "ventas",
    params: {},
    shape: {
      filters: [{ field: "sala", op: "eq", value: { kind: "variable", name: "sala" } }],
      groupBy: ["sala"],
      measures: MEASURES,
    },
    slots: { columns: ["sala", "prestamos", "devueltos"] },
  },
};
const VARIABLES = { sala: { type: "choice", label: "Sala", default: null } };

const chosenIn = (page: Page) => new URL(page.url()).searchParams.get("v.sala");
const drawing = (piece: Locator) => piece.getByRole("button", { name: /^Préstamos y Devueltos: / });
const centerOf = async (one: Locator) => {
  const found = await one.boundingBox();
  if (!found) throw new Error("It is not in sight.");
  return [found.x + found.width / 2, found.y + found.height / 2] as const;
};

async function openPage(page: Page) {
  const dataset = await prepare(page);
  await crearPagina(
    page,
    dataset,
    "salas",
    [scatter({}, { more: CHOSEN }), TABLE],
    true,
    VARIABLES,
  );
  await page.goto(`/w/${ESPACIO.direccion}/p/salas`);
  const piece = celda(page, "Salas");
  await expect(drawing(piece)).toBeVisible();
  return { piece, table: celda(page, "Detalle") };
}

/** What is said of a point, and that it covers neither the point nor its name. */
async function cardOf(page: Page, piece: Locator, name: string) {
  const card = piece.locator("[data-scatter-card]");
  await expect(card).toBeVisible();
  await expect(card).toContainText(name);
  const [over, around] = [await card.boundingBox(), await piece.boundingBox()];
  const ring = await piece.locator("[data-scatter-ring=pointed]").boundingBox();
  if (!over || !around || !ring)
    throw new Error("The card, its point or the piece is not in sight.");
  const covers =
    over.x < ring.x + ring.width &&
    over.x + over.width > ring.x &&
    over.y < ring.y + ring.height &&
    over.y + over.height > ring.y;
  expect(covers, "the card over its point").toBe(false);
  expect(over.x).toBeGreaterThanOrEqual(0);
  expect(over.x + over.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  return card;
}

test("what goes out has its name and its figure, and choosing it filters the page", async ({
  page,
}) => {
  const { piece, table } = await openPage(page);
  await expect(piece).toContainText(w.out);
  await expect(piece).toContainText("de 43");
  await expect(piece).toContainText("1 fila sin sus dos medidas no se dibuja.");
  const names = piece.locator("[data-scatter-name=out]");
  await expect(names).toContainText(["Sala 12", "Sala 30"]);
  await expect(piece.getByRole("table").first()).toContainText("Sala 12");
  // The table only has on the page the rows that are in sight.
  await expect.poll(() => table.getByRole("row").count()).toBeGreaterThan(5);

  // The two are the only ones in the color of what goes out.
  const out = piece.locator("[data-scatter-point=out]");
  await expect(out).toHaveCount(2);
  const [x, y] = await centerOf(out.first());
  await page.mouse.move(x, y);
  const card = await cardOf(page, piece, "Sala");
  await expect(card).toContainText(w.median);
  await page.mouse.click(x, y);
  await expect.poll(() => chosenIn(page)).toMatch(/^Sala (12|30)$/);
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table).toContainText(chosenIn(page) ?? "");
});

test("without a mouse it goes from point to point, says each one aloud and chooses it", async ({
  page,
}) => {
  const { piece, table } = await openPage(page);
  const button = drawing(piece);
  await button.focus();
  await page.keyboard.press("Home");
  const aloud = piece.locator("[aria-live=polite]");
  await expect(aloud).toContainText("Sala 01");
  await page.keyboard.press("ArrowRight");
  await expect(aloud).toContainText("Sala 02");
  await cardOf(page, piece, "Sala 02");
  await page.keyboard.press("End");
  await expect(aloud).toContainText("Sala 43");
  await page.keyboard.press("Escape");
  await expect(piece.locator("[data-scatter-card]")).toHaveCount(0);

  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect.poll(() => chosenIn(page)).toBe("Sala 43");
  await expect(table.getByRole("row")).toHaveCount(2);
});

test("how wide the usual is and what it is told apart by are chosen on the page, and stay", async ({
  page,
}) => {
  const dataset = await prepare(page);
  const { pageId } = await crearPagina(page, dataset, "salas", [scatter({})]);
  await page.goto(`/w/${ESPACIO.direccion}/pages/${pageId}`);
  const piece = drawnPage(page).getByRole("region", { name: "Salas" });
  await page
    .getByRole("button", { name: es.viewer.configure.replace("{name}", "Salas") })
    .press("Enter");
  await openTool(page, es.pages.strip.look);
  const panel = chartLook(page, "Dispersión");
  await expect(panel).toBeVisible();
  // Nothing of it is left in the code.
  await expect(panel.getByRole("button", { name: t.seeCode })).toHaveCount(0);
  await expect(piece.locator("[data-scatter-usual=band]")).toHaveCount(1);

  const usual = panel.getByRole("button", { name: "Lo normal", exact: true });
  if ((await usual.getAttribute("aria-expanded")) === "false") await usual.click();
  await panel
    .getByRole("combobox", { name: "Lo normal es", exact: true })
    .selectOption({ label: "Cuatro cuadrantes" });
  await expect(piece.locator("[data-scatter-usual=band]")).toHaveCount(0);
  await panel.getByRole("textbox", { name: "Nombre arriba a la derecha" }).fill("Las más usadas");
  await expect(piece.getByText("Las más usadas").first()).toBeVisible();

  await page.getByRole("button", { name: editor.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: editor.saved })).toBeVisible();
  await page.reload();
  await expect(piece.getByText("Las más usadas").first()).toBeVisible();
  await expect(piece.locator("[data-scatter-usual=band]")).toHaveCount(0);
});

test("one made before keeps its quadrants, their names and their counts", async ({ page }) => {
  const dataset = await prepare(page);
  await crearPagina(page, dataset, "salas", [
    scatter({ topRight: "Estrellas" }, { typeVersion: 1 }),
  ]);
  await page.goto(`/w/${ESPACIO.direccion}/p/salas`);
  const piece = celda(page, "Salas");
  await expect(piece.locator("[data-scatter-corner=topRight]")).toContainText(/Estrellas\s*\d+/);
  await expect(piece.locator("[data-scatter-corner]")).toHaveCount(4);
  // It said nothing of what is usual, and it does not start saying it on its own.
  await expect(piece).not.toContainText(w.out);
  await expect(piece).toContainText("Barrio");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("a finger says what each one is, the list takes the place of the drawing, and it goes back", async ({
    page,
  }) => {
    const { piece } = await openPage(page);
    await sinDesbordeHorizontal(page, "salas");
    const [x, y] = await centerOf(piece.locator("[data-scatter-point=out]").first());
    await page.touchscreen.tap(x, y);
    await cardOf(page, piece, "Sala");
    await expect.poll(() => chosenIn(page)).toMatch(/^Sala (12|30)$/);

    await piece.getByRole("button", { name: said(w.inside, { count: "41" }) }).click();
    const close = piece.getByRole("button", { name: w.close, exact: true });
    await expect(close).toBeVisible();
    await piece.getByRole("searchbox", { name: w.search }).fill("sala 07");
    await expect(piece.getByRole("row").filter({ hasText: /^Sala \d/ })).toHaveCount(1);
    await piece.getByRole("button", { name: "Sala 07" }).click();
    await expect(close).toHaveCount(0);
    await expect.poll(() => chosenIn(page)).toBe("Sala 07");
  });
});
