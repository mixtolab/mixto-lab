/**
 * A table opens with its rows (ADR 0359): nobody presses anything to see them, each column says what
 * it brings, and what is changed of one is seen in the rows at once. The library is made up.
 */
import { prepararDataset } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { chooseColumn, openPanel, publish, rowsOf, showQuery } from "./table";

const FUENTE = { nombre: "recorrido_filas", clave: "clave-inventada-filas-6613" };
const API = `/api/w/${ESPACIO.direccion}`;

test.beforeEach(async () => {
  await resetInstallation();
  await crearFuente(FUENTE, {
    prestamos: `select n as prestamo, date '2031-03-01' + n as dia, 0.5 * n as horas,
      case when n % 4 = 0 then 'Mapas' else 'Novelas' end as seccion
      from generate_series(1, 40) as n`,
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test("a table opens with its rows and nothing of the draft is written", async ({ page }) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(
    page,
    FUENTE,
    "Préstamos",
    `select * from ${FUENTE.nombre}.prestamos order by prestamo`,
  );
  const draft = async () => {
    const response = await page.request.get(`${API}/datasets/${dataset}`);
    const { draft } = (await response.json()) as {
      draft: {
        revision: number;
        definition: { columns: { name: string; label: string | null }[] };
      };
    };
    return draft;
  };
  const before = await draft();

  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const rows = rowsOf(page);
  await expect(rows.getByRole("cell", { name: "Novelas" }).first()).toBeVisible();
  await expect(page.getByText("40 filas", { exact: true })).toBeVisible();
  // Each column says what it brings, in words too.
  await expect(rows.getByRole("columnheader", { name: /^prestamo 1 a 40/ })).toBeVisible();
  await expect(rows.getByRole("columnheader", { name: /^seccion Novelas 75/ })).toBeVisible();
  await expect(page.getByTestId("draft-state")).toHaveText("Guardado");
  expect((await draft()).revision).toBe(before.revision);

  // A column is chosen from its header or from the list at the left, and it is the same one.
  await chooseColumn(page, "horas");
  const list = page.getByRole("region", { name: "Datos", exact: true });
  await expect(list.getByRole("button", { name: /^horas/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await list.getByRole("button", { name: /^seccion/ }).click();
  await expect(
    rows.getByRole("columnheader").getByRole("button", { name: /^seccion/ }),
  ).toHaveAttribute("aria-pressed", "true");

  // What is said of it is seen in the rows at once, and it is a change like any other.
  const hours = await chooseColumn(page, "horas");
  await hours.getByLabel("Nombre de horas").fill("Duración");
  const named = page.getByRole("region", { name: "Lo que se puede cambiar de Duración" });
  await named.getByRole("button", { name: /^Se ve como/ }).click();
  await page.getByLabel("Formato").selectOption("number");
  await page.getByLabel("Unidad").fill("h");
  await page.keyboard.press("Escape");
  await expect(rows.getByRole("cell", { name: /^0,5\sh$/ })).toBeVisible();
  await expect(page.getByTestId("draft-state")).toHaveText("Sin guardar");

  // Publishing keeps the columns that are seen, although nobody ran the query.
  await publish(page);
  await expect(page.getByText("Ahora los lectores ven la versión 2.")).toBeVisible();
  expect((await draft()).definition.columns.map((one) => one.label ?? one.name)).toEqual([
    "prestamo",
    "dia",
    "Duración",
    "seccion",
  ]);

  // Who comes for a column finds it chosen.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}?column=dia`);
  await expect(page.getByRole("region", { name: "Lo que se puede cambiar de dia" })).toBeVisible();
});

test("a table that says nothing yet asks for its query, and one that needs a value asks for it", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(page, FUENTE, "Préstamos por sección", "select 1 as uno");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Recién hecha");
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
  await expect(page.getByRole("textbox", { name: "Texto de la consulta" })).toBeVisible();
  await expect(
    page.getByText("Esta tabla todavía no dice de dónde salen sus filas."),
  ).toBeVisible();

  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await expect(rowsOf(page)).toBeVisible();
  await showQuery(page);
  const query = page.getByRole("textbox", { name: "Texto de la consulta" });
  await query.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    `select prestamo from ${FUENTE.nombre}.prestamos where seccion = {{seccion}}`,
  );
  await openPanel(page, "values");
  await page.getByRole("button", { name: "Declarar seccion" }).click();
  await page.getByLabel("Obligatorio").check();
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByText("Borrador guardado.", { exact: true })).toBeVisible();

  await page.reload();
  await expect(
    page.getByText("Faltan valores para leer las filas. Escríbelos arriba."),
  ).toBeVisible();
  // By its role: while a page arrives there may be a hidden copy of it, and only the role leaves it out.
  await page.getByRole("textbox", { name: "seccion (obligatorio)", exact: true }).fill("Mapas");
  await page.getByRole("button", { name: "Leer con estos valores" }).click();
  await expect(page.getByText("10 filas", { exact: true })).toBeVisible();
});
