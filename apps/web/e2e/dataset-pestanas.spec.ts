/**
 * What is typed in the tabs of the dataset editor that save on their own is not lost by looking at
 * another tab or by running, each tab says it has something unsaved, and leaving asks first
 * (ADR 0340). The sales are made up.
 */
import { prepararDataset } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const FUENTE = { nombre: "recorrido_pestanas", clave: "clave-inventada-pestanas-4020" };

test.beforeEach(async () => {
  await resetInstallation();
  await crearFuente(FUENTE, {
    ventas: "select n as id, n * 10 as total from generate_series(1, 3) as n",
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

const tab = (page: Page, name: string) => page.getByRole("tab", { name: new RegExp(`^${name}`) });
const open = (page: Page, name: string) => tab(page, name).click();

/** Clicks the link that leaves the editor, says no, and answers what was asked. */
async function tryToLeave(page: Page): Promise<string> {
  let asked = "";
  page.once("dialog", (dialog) => {
    asked = dialog.message();
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: "Todos los datasets" }).click();
  return asked;
}

test("what is typed in a tab stays until it is saved, and leaving asks", async ({ page }) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(page, FUENTE, "Ventas por pestaña");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);

  await open(page, "Datos");
  await page.getByLabel("Nombre").fill("Otro nombre");
  await page.getByLabel("Descripción").fill("Escrita y sin guardar");
  await expect(tab(page, "Datos")).toContainText("sin guardar");

  await open(page, "Caché");
  await page.getByLabel("Política de este dataset").selectOption("manual");
  await expect(tab(page, "Caché")).toContainText("sin guardar");

  await open(page, "Guardado");
  await page.getByRole("radio", { name: /^Guardado/ }).check();
  await page.getByLabel("Tope de filas").fill("5");
  await expect(tab(page, "Guardado")).toContainText("sin guardar");

  // Running goes to the results: nothing typed is lost on the way.
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await expect(tab(page, "Resultados")).toHaveAttribute("aria-selected", "true");
  for (const name of ["Datos", "Caché", "Guardado"]) {
    await expect(tab(page, name)).toContainText("sin guardar");
  }

  await open(page, "Datos");
  await expect(page.getByLabel("Nombre")).toHaveValue("Otro nombre");
  await expect(page.getByLabel("Descripción")).toHaveValue("Escrita y sin guardar");
  await open(page, "Caché");
  await expect(page.getByLabel("Política de este dataset")).toHaveValue("manual");
  await open(page, "Guardado");
  await expect(page.getByLabel("Tope de filas")).toHaveValue("5");

  // Running measured the columns: with the query draft saved, what asks now is the tabs.
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(page.getByTestId("draft-state")).not.toHaveText("Cambios sin guardar");
  expect(await tryToLeave(page)).toContain("Hay cambios sin guardar");
  await expect(page).toHaveURL(new RegExp(`/datasets/${dataset}$`));

  // Each tab saves its own: its mark goes and the others stay.
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(tab(page, "Guardado")).not.toContainText("sin guardar");
  await expect(tab(page, "Caché")).toContainText("sin guardar");

  await open(page, "Caché");
  await page.getByRole("button", { name: "Guardar política" }).click();
  await expect(tab(page, "Caché")).not.toContainText("sin guardar");
  expect(await tryToLeave(page)).toContain("Hay cambios sin guardar");

  await open(page, "Datos");
  await page.getByRole("button", { name: "Guardar datos" }).click();
  await expect(tab(page, "Datos")).not.toContainText("sin guardar");
  await expect(page.getByLabel("Nombre")).toHaveValue("Otro nombre");

  // With all saved, leaving does not ask.
  await page.getByRole("link", { name: "Todos los datasets" }).click();
  await expect(page).toHaveURL(/\/datasets$/);
});
