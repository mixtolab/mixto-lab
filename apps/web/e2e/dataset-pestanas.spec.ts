/**
 * What is typed in the panels of a table that save on their own is not lost by opening another or by
 * reading the rows again, the bar says which one has something unsaved, and leaving asks first
 * (ADR 0341). The sales are made up.
 */
import es from "../messages/es.json" with { type: "json" };
import { DATA } from "./data-place";
import { prepararDataset } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { openPanel, rowsOf } from "./table";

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

/** Clicks the link that leaves the table, says no, and answers what was asked. */
async function tryToLeave(page: Page): Promise<string> {
  let asked = "";
  page.once("dialog", (dialog) => {
    asked = dialog.message();
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: es.nav.data, exact: true }).last().click();
  return asked;
}

test("what is typed in a panel stays until it is saved, and leaving asks", async ({ page }) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(page, FUENTE, "Ventas por pestaña");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const state = page.getByTestId("draft-state");
  await expect(rowsOf(page)).toBeVisible();
  await expect(state).toHaveText("Guardado");

  await openPanel(page, "about");
  await page.getByLabel("Nombre").fill("Otro nombre");
  await page.getByLabel("Descripción").fill("Escrita y sin guardar");
  await expect(state).toHaveText("Sin guardar en «Esta tabla»");

  await openPanel(page, "reading");
  await page.getByRole("radio", { name: /^De una copia/ }).check();
  await page.getByLabel("Tope de filas").fill("5");
  await page.getByLabel("Se lee de nuevo").selectOption("manual");

  // Reading the rows again loses nothing of what was typed.
  const read = page.waitForResponse((response) => response.url().endsWith("/queries/run"));
  await page.getByRole("button", { name: "Leer de nuevo" }).click();
  expect((await read).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Leer de nuevo" })).toBeVisible();
  await expect(page.getByLabel("Tope de filas")).toHaveValue("5");
  await expect(page.getByLabel("Se lee de nuevo")).toHaveValue("manual");
  await openPanel(page, "about");
  await expect(page.getByLabel("Nombre")).toHaveValue("Otro nombre");
  await expect(page.getByLabel("Descripción")).toHaveValue("Escrita y sin guardar");

  // Nothing of the draft changed: what asks is the panels.
  await expect(state).toHaveText("Sin guardar en «Esta tabla»");
  expect(await tryToLeave(page)).toContain("Hay cambios sin guardar");
  await expect(page).toHaveURL(new RegExp(`/datasets/${dataset}$`));

  // Each one saves its own, and what is left is said by its name: touching it opens it.
  await page.getByRole("button", { name: "Guardar datos" }).click();
  await expect(page.getByRole("heading", { name: "Otro nombre", level: 1 })).toBeVisible();
  await expect(state).toHaveText("Sin guardar en «Cómo se lee»");
  await state.getByRole("button").click();
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados.")).toBeVisible();
  await expect(state).toHaveText("Sin guardar en «Cómo se lee»");
  expect(await tryToLeave(page)).toContain("Hay cambios sin guardar");
  await page.getByRole("button", { name: "Guardar cada cuánto" }).click();
  await expect(state).toHaveText("Guardado");

  // With all saved, leaving does not ask.
  await page.getByRole("link", { name: es.nav.data, exact: true }).last().click();
  await expect(page).toHaveURL(new RegExp(`${DATA}$`));
});
