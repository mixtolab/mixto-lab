import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, cambiarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Esquema del resultado (tarea 14): los ajustes por columna, y el aviso cuando la fuente cambia
 * una columna después de publicar. La fuente es de verdad; los datos son inventados.
 */
const FUENTE = { nombre: "recorrido_esquema", clave: "clave-inventada-de-esquema-5519" };

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas: `select region, total from (values ('norte', 100.50), ('sur', 250.00)) as v(region, total)`,
  });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

const consulta = (page: Page) => page.getByRole("textbox", { name: "Texto de la consulta" });
const aviso = (page: Page, texto: string) => page.getByText(texto, { exact: true });

test("esquema: ajustes por columna, y cambiar una columna en la fuente marca el dataset y la nombra", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await conectarFuente(page.request, FUENTE, "Fuente de ventas");

  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Ventas por región");
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
  await consulta(page).click();
  await page.keyboard.insertText("select * from ventas");

  // Al ejecutar el borrador se miden las columnas, y se pueden ajustar.
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });
  await ejecutar.click();
  await expect(page.getByText("2 filas", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Columnas" }).click();
  await expect(page.locator("#column-0-role")).toHaveValue("dimension");
  await expect(page.locator("#column-1-role")).toHaveValue("measure");
  await page.locator("#column-1-label").fill("Total vendido");
  await page.locator("#column-1-format").selectOption("currency");
  await page.locator("#column-1-decimals").selectOption("2");

  // Volver a medir conserva los ajustes.
  await ejecutar.click();
  await expect(page.getByText("2 filas", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Columnas" }).click();
  await expect(page.locator("#column-1-label")).toHaveValue("Total vendido");
  await expect(page.locator("#column-1-format")).toHaveValue("currency");

  // Se publica con esas columnas guardadas.
  await page.getByRole("button", { name: "Guardar versión" }).click();
  const formulario = page.getByRole("form", { name: "Guardar una versión" });
  await formulario.getByLabel("Publicarla ahora").check();
  await formulario.getByRole("button", { name: "Guardar versión" }).click();
  await expect(aviso(page, "Ahora los lectores ven la versión 1.")).toBeVisible();

  // Ejecutar la publicada con la fuente igual no avisa nada.
  await page.getByLabel("Qué ejecutar").selectOption("published");
  await ejecutar.click();
  await expect(page.getByText("2 filas", { exact: true })).toBeVisible();
  await expect(page.getByTestId("schema-change")).toHaveCount(0);

  // La fuente cambia una columna: ejecutar la publicada marca el dataset y nombra la columna.
  await cambiarFuente(FUENTE, "alter table ventas rename column total to monto");
  await ejecutar.click();
  const cambio = page.getByTestId("schema-change");
  await expect(cambio).toBeVisible();
  await expect(cambio).toContainText("la versión 1 ya no calza");
  await expect(cambio).toContainText("Falta la columna total (decimal)");
  await expect(cambio).toContainText("Columna nueva: monto (decimal)");

  // Sigue marcado al volver a abrir el dataset.
  await page.reload();
  await expect(page.getByTestId("schema-change")).toContainText("Falta la columna total");

  // Cuando la fuente vuelve a lo de antes, la marca se quita al ejecutar de nuevo.
  await cambiarFuente(FUENTE, "alter table ventas rename column monto to total");
  await page.getByLabel("Qué ejecutar").selectOption("published");
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await expect(page.getByTestId("schema-change")).toHaveCount(0);
});
