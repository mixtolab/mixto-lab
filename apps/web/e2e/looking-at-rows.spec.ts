/**
 * Touching a bar over a column looks at its rows (ADR 0392): the other columns answer, they can be
 * looked for in all of the table, and they can be the only ones that stay, without writing anything
 * and with a way back. The library is made up.
 */
import type { Page } from "@playwright/test";
import es from "../messages/es.json" with { type: "json" };
import { prepararDataset } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { barOf, chooseColumn, rowsOf, showQuery } from "./table";

const FUENTE = { nombre: "recorrido_mira", clave: "clave-inventada-mira-4471" };
const words = es.datasets.table.looking;

test.beforeEach(async () => {
  await resetInstallation();
  await crearFuente(FUENTE, {
    // One in four is a map, and the long ones are all of them.
    prestamos: `select n as prestamo, date '2031-03-01' + n as dia, (n % 4) * 1.5 as horas,
      case when n % 4 = 0 then 'Mapas' else 'Novelas' end as seccion
      from generate_series(1, 40) as n`,
    // It does not fit in a reading.
    lecturas: `select n as lectura, case when n > 300 then 'Mapas' when n % 2 = 0 then 'Novelas'
      else 'Cuentos' end as seccion from generate_series(1, 400) as n`,
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

const line = (page: Page) => page.getByRole("region", { name: words.looking, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function openTable(page: Page, name: string, table: string) {
  await completarPrimerArranque(page);
  const query = `select * from ${FUENTE.nombre}.${table}`;
  const id = await prepararDataset(page, FUENTE, name, query);
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${id}`);
  await expect(rowsOf(page).getByRole("listbox").first()).toBeVisible();
  return query;
}

test("a bar shows its rows, and only they can stay, with a way back", async ({ page }) => {
  const query = await openTable(page, "Préstamos", "prestamos");
  const rows = rowsOf(page);

  await barOf(page, "seccion", /^Mapas: 10 filas, 25/).click();
  await expect(line(page)).toContainText("10 de 40 filas");
  await expect(rows.getByRole("cell", { name: "Novelas" })).toHaveCount(0);
  await expect(barOf(page, "seccion", /^Mapas/)).toHaveAttribute("aria-selected", "true");
  // A column is still chosen by its name, and what is looked at stays as it is.
  await chooseColumn(page, "horas");
  await expect(rows.getByRole("cell", { name: "Novelas" })).toHaveCount(0);
  await button(page, "Listo").click();

  // From the keyboard, another column narrows it, and the same bar again leaves it out.
  const loans = rows.getByRole("listbox", { name: "Qué trae prestamo", exact: true });
  await loans.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(line(page)).toContainText("1 de 40 filas");
  await expect(rows.getByRole("cell", { name: "40", exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("looking.png"), animations: "disabled" });
  await page.keyboard.press("Enter");
  await expect(line(page)).toContainText("10 de 40 filas");

  // Several are swept with the mouse.
  const first = await barOf(page, "prestamo", /^1 a|^0 a|^1:/)
    .first()
    .boundingBox();
  if (first === null) throw new Error("No bar");
  await page.mouse.move(first.x + 1, first.y + 20);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width * 9.5, first.y + 25, { steps: 4 });
  await page.mouse.up();
  await expect(line(page).getByRole("button", { name: /^Dejar de mirar prestamo/ })).toBeVisible();
  await expect(line(page)).not.toContainText("10 de 40 filas");
  await line(page)
    .getByRole("button", { name: /^Dejar de mirar prestamo/ })
    .click();

  await button(page, words.keep).click();
  await expect(page.getByText("La tabla quedó con 10 filas.")).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  await expect(rows.getByRole("cell", { name: "Novelas" })).toHaveCount(0);
  await showQuery(page);
  const text = page.getByRole("textbox", { name: "Texto de la consulta" });
  await expect(text).toContainText(`${query}where "seccion" = 'Mapas'`);

  await button(page, words.undo).click();
  await expect(rows.getByRole("cell", { name: "Novelas" }).first()).toBeVisible();
  await expect(text).not.toContainText("where");
});

test("in a table that does not fit, they are looked for in all of it", async ({ page }) => {
  await openTable(page, "Lecturas", "lecturas");
  const rows = rowsOf(page);
  await barOf(page, "seccion", /^Novelas: 25 filas/).click();
  await expect(line(page)).toContainText("25 de las primeras 50 filas");
  await button(page, words.seek).click();
  await expect(line(page)).toContainText("150 filas en toda la tabla · se ven 50");
  // What was found is already of all of it: the same is not offered again.
  await expect(button(page, words.seek)).toHaveCount(0);

  // Over what was found one can go on, and with fewer of them they all fit.
  await barOf(page, "lectura", /./).first().click();
  await expect(line(page)).toContainText(/de las primeras 50 filas/);
  await button(page, words.seek).click();
  await expect(line(page)).toContainText("2 filas en toda la tabla");
  await expect(line(page)).not.toContainText("se ven");
  await page.screenshot({ path: test.info().outputPath("whole.png"), animations: "disabled" });

  await button(page, words.all).click();
  await expect(line(page)).toHaveCount(0);
  await expect(rows.getByRole("cell", { name: "Cuentos" }).first()).toBeVisible();
});
