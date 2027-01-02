/**
 * A column calculated with a formula (ADR 0520): it is added after the last one by touching the others, its values are
 * seen before keeping it, and from then on it is one more column of the table. The library is made up.
 */
import type { Locator, Page } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { API, prepararDataset } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { chooseColumn, publish, rowsOf, showQuery } from "./table";

const FUENTE = { nombre: "recorrido_calcula", clave: "clave-inventada-calcula-2290" };
const words = es.datasets.calculated;

test.beforeEach(async () => {
  await resetInstallation();
  await crearFuente(FUENTE, {
    // Some days nothing was lent (8) and some nothing was lost (13): what is divided by them is empty.
    dias: `select date '2031-03-01' + n as dia, (n % 5) * 10 as prestados, n % 3 as perdidos,
      case when n % 2 = 0 then 'Norte' else 'Sur' end as sede from generate_series(1, 40) as n`,
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

const button = (within: Page | Locator, name: string | RegExp) =>
  within.getByRole("button", typeof name === "string" ? { name, exact: true } : { name });
const making = (page: Page) => page.getByRole("region", { name: words.making, exact: true });
const header = (page: Page, name: string) =>
  rowsOf(page)
    .getByRole("columnheader")
    .filter({ has: page.getByText(name, { exact: true }) });
/** Touches a column in the table, to put it where one is waited for. */
const touch = (page: Page, name: string) =>
  header(page, name).getByText(name, { exact: true }).first().click();

/** How it is made, from the list of ways. */
async function make(page: Page, kind: string): Promise<void> {
  await button(making(page), new RegExp(`^${words.how}`)).click();
  await page.getByRole("menuitemradio", { name: kind, exact: true }).click();
}
const columnList = (page: Page, slot: string) =>
  page.getByRole("listbox", { name: slot, exact: true });

async function openTable(page: Page): Promise<string> {
  await completarPrimerArranque(page);
  const query = `select * from ${FUENTE.nombre}.dias order by dia`;
  const id = await prepararDataset(page, FUENTE, "Días", query);
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${id}`);
  await expect(rowsOf(page).getByRole("cell", { name: "Norte" }).first()).toBeVisible();
  return id;
}

async function addTaken(page: Page, operator: string | null = null): Promise<void> {
  await button(rowsOf(page), es.datasets.grid.add).click();
  await touch(page, "prestados");
  if (operator !== null) {
    await button(making(page), new RegExp(`^${words.operation}`)).click();
    await page.getByRole("menuitemradio", { name: operator }).click();
  }
  await touch(page, "perdidos");
}

async function save(page: Page): Promise<void> {
  await button(page, es.datasets.actions.saveDraft).click();
  // The table was already published: what was just kept is not for the readers yet.
  await expect(page.getByTestId("draft-state")).toHaveText(es.datasets.header.draftAhead);
}

test("a column is made by touching the others, kept with the table and published", async ({
  page,
}) => {
  const id = await openTable(page);
  await addTaken(page);
  // Its values are there before keeping it, and what is said of them too.
  await expect(making(page)).toContainText("Calculada en las 40 filas, sin vacías");
  await expect(rowsOf(page).getByRole("row").nth(1).getByRole("cell").last()).toBeEmpty();
  await expect(rowsOf(page).getByRole("row").nth(1)).toContainText("9");
  await page.screenshot({ path: test.info().outputPath("making.png"), animations: "disabled" });
  await making(page).getByLabel(words.name).fill("Quedaron");
  await button(making(page), words.add).click();
  await expect(making(page)).toHaveCount(0);
  await expect(header(page, "Quedaron")).toBeVisible();

  // Another one comes out of it: what is empty is said with its reason.
  await button(rowsOf(page), es.datasets.grid.add).click();
  await make(page, words.kinds.formula);
  await making(page).getByRole("textbox", { name: words.formula }).fill("[Quedaron] / [prestados]");
  await making(page).getByLabel(words.name).fill("Parte");
  await expect(making(page)).toContainText("Vacía en 8 de 40 filas, porque prestados es cero");
  await button(making(page), words.add).click();
  await save(page);

  // It is there when coming back, with the sentence it was made with.
  await page.reload();
  await expect(header(page, "Parte")).toBeVisible();
  const own = await chooseColumn(page, "Quedaron");
  await expect(button(own, `${words.slots.left}: prestados`)).toBeVisible();
  await expect(button(own, `${words.slots.right}: perdidos`)).toBeVisible();

  // Taking it out says what stops working, and there is a way back.
  await button(own, words.remove).click();
  await expect(page.getByText("La usa Parte. Sin ella no se puede calcular.")).toBeVisible();
  await button(page, "Quitar las 2").click();
  await expect(header(page, "Parte")).toHaveCount(0);
  await button(page, es.datasets.table.looking.undo).click();
  await expect(header(page, "Parte")).toBeVisible();

  await publish(page);
  await expect(page.getByText("Ahora los lectores ven la versión 2.")).toBeVisible();
  const run = await page.request.post(`${API}/queries/run`, {
    data: { datasetId: id, source: "published" },
  });
  const { columns, rows } = (await run.json()) as {
    columns: { name: string }[];
    rows: (string | number | null)[][];
  };
  expect(columns).toHaveLength(6);
  const of = (at: number) => rows.map((row) => (row[at] === null ? null : Number(row[at])));
  const [lent, lost, left, part] = [of(1), of(2), of(4), of(5)];
  expect(left).toEqual(lent.map((one, row) => (one ?? 0) - (lost[row] ?? 0)));
  expect(part.filter((one) => one === null)).toHaveLength(8);
});

test("it is made without leaving the keyboard: its name, its columns from a list, and Enter", async ({
  page,
}) => {
  await openTable(page);
  await button(rowsOf(page), es.datasets.grid.add).click();
  const name = making(page).getByLabel(words.name);
  await expect(name).toBeFocused();
  // What there is to choose is in sight before touching anything.
  for (const slot of [words.slots.left, words.slots.right])
    await expect(button(making(page), `${slot}: ${words.choose}`)).toBeVisible();
  await name.fill("Quedaron");
  await name.press("Enter");
  const first = columnList(page, words.slots.left);
  await expect(first).toBeFocused();
  // All of them: the one that is chosen first says how it is made.
  await expect(first.getByRole("option")).toHaveText(["dia", "prestados", "perdidos", "sede"]);
  await first.press("ArrowDown");
  await first.press("Enter");
  const other = button(making(page), `${words.slots.right}: ${words.choose}`);
  await expect(other).toBeFocused();
  await other.press("Enter");
  const second = columnList(page, words.slots.right);
  await expect(second.getByRole("option")).toHaveText(["prestados", "perdidos"]);
  await second.getByRole("option", { name: "perdidos" }).click();
  await expect(making(page)).toContainText("Calculada en las 40 filas, sin vacías");
  await expect(button(making(page), words.add)).toBeFocused();
  // And from its name too, once nothing is missing.
  await name.press("Enter");
  await expect(making(page)).toHaveCount(0);
  await expect(header(page, "Quedaron")).toBeVisible();

  // A date starts its own sentence.
  await button(rowsOf(page), es.datasets.grid.add).click();
  await button(making(page), `${words.slots.left}: ${words.choose}`).click();
  await first.getByRole("option", { name: "dia" }).click();
  await expect(button(making(page), `${words.slots.of}: dia`)).toBeVisible();
  await expect(button(making(page), `${words.part}: ${words.parts.weekday}`)).toBeVisible();
});

test("if the query no longer brings what it uses, it says so and it is mended there", async ({
  page,
}) => {
  await openTable(page);
  await addTaken(page);
  await making(page).getByLabel(words.name).fill("Quedaron");
  await button(making(page), words.add).click();
  await save(page);

  await showQuery(page);
  const text = page.getByRole("textbox", { name: "Texto de la consulta" });
  await text.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    `select dia, prestados, sede from ${FUENTE.nombre}.dias order by dia`,
  );
  await text.press("ControlOrMeta+Enter");
  await button(page, "Filas").click();
  await expect(header(page, "Quedaron")).toContainText(es.datasets.grid.unmade);

  await button(page, es.datasets.actions.saveDraft).click();
  await expect(
    page.getByText("Quedaron no se puede calcular. Corrígela o quítala para guardar."),
  ).toBeVisible();
  await button(page, "Ver Quedaron").click();
  await expect(page.getByText("No hay una columna «perdidos»")).toBeVisible();
  // The place of the one that is missing waits: one touch mends it.
  await touch(page, "prestados");
  await expect(header(page, "Quedaron")).not.toContainText(es.datasets.grid.unmade);
  await save(page);
});

test("whoever arrives by its address finds it open, with the number it was made with", async ({
  page,
}) => {
  const id = await openTable(page);
  await button(rowsOf(page), es.datasets.grid.add).click();
  await make(page, words.kinds.formula);
  await making(page)
    .getByRole("textbox", { name: words.formula })
    .fill("IFEMPTY([prestados], 12.5)");
  await making(page).getByLabel(words.name).fill("Estimados");
  await button(making(page), words.add).click();
  await save(page);

  // The server already draws it open, and nothing of what it sends is blocked (`fixtures.ts`).
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${id}?column=estimados`);
  const own = page.getByRole("region", { name: "Lo que se puede cambiar de Estimados" });
  await expect(own.getByRole("textbox", { name: words.filling })).toHaveValue("12,5");
});

test("without room for the list beside them, the rows take what is left of the screen", async ({
  page,
}) => {
  await openTable(page);
  // What is between the last row in sight and the way to the list is room that nobody uses.
  const unused = async () => {
    const rows = await rowsOf(page).boundingBox();
    const list = await button(page, es.pages.data.label).boundingBox();
    if (rows === null || list === null) throw new Error("They are not in sight");
    return Math.round(list.y - (rows.y + rows.height));
  };
  for (const width of [945, 820, 390]) {
    for (const height of [620, 807, 1180]) {
      await page.setViewportSize({ width, height });
      await expect.poll(unused, `${width} × ${height}`).toBe(0);
    }
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("it is made the same way, with its column in sight", async ({ page }) => {
    await openTable(page);
    await addTaken(page, words.operators.share);
    await expect(making(page)).toContainText("Vacía en 13 de 40 filas, porque perdidos es cero");
    const made = rowsOf(page).locator("th[data-making]");
    await expect(made).toBeInViewport({ ratio: 1 });
    await expect(made).toContainText("prestados como % de perdidos");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(wide).toBeLessThanOrEqual(390);
    await page.screenshot({ path: test.info().outputPath("phone.png"), animations: "disabled" });
    await button(making(page), words.add).click();
    await save(page);
  });
});
