import type { Page } from "@playwright/test";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, PROPIETARIO } from "./helpers";

/**
 * A form is on the screen before its code arrives, and on a slow machine there is time to type in it.
 * What was typed stays when the page finishes loading: a field with a `value` of its own used to go
 * back to what it had.
 */
test.beforeEach(async () => {
  await resetInstallation();
});

/** Opens a screen and keeps its code waiting. Returns what lets it in. */
async function openWithoutItsCode(page: Page, address: string): Promise<() => Promise<void>> {
  let letIn = () => {};
  const waiting = new Promise<void>((resolve) => {
    letIn = resolve;
  });
  await page.route("**/_next/static/**/*.js", async (route) => {
    await waiting;
    await route.continue();
  });
  await page.goto(address, { waitUntil: "commit" });
  return async () => {
    letIn();
    await page.waitForLoadState("load");
  };
}

test("the account of the first start", async ({ page }) => {
  const load = await openWithoutItsCode(page, "/setup");
  await page.getByLabel("Tu nombre").fill(PROPIETARIO.nombre);
  await page.getByLabel("Correo").fill(PROPIETARIO.correo);
  await load();
  await page.getByLabel("Contraseña", { exact: true }).fill(PROPIETARIO.clave);
  await expect(page.getByLabel("Tu nombre")).toHaveValue(PROPIETARIO.nombre);
  await expect(page.getByLabel("Correo")).toHaveValue(PROPIETARIO.correo);
  await page.getByRole("button", { name: "Crear cuenta", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Ponle nombre a tu espacio" })).toBeVisible();
});

test("the name of the workspace", async ({ page }) => {
  await completarPrimerArranque(page);
  const load = await openWithoutItsCode(page, `/w/${ESPACIO.direccion}/settings/general`);
  const name = page.getByLabel("Nombre del espacio");
  await name.fill("Panadería Sol");
  await load();
  // The list of currencies is built by the code: once it is there, the form is ready.
  await expect(page.getByLabel("Moneda").locator("option[value=CLP]")).toBeAttached();
  await expect(name).toHaveValue("Panadería Sol");
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Guardado" })).toBeVisible();
  await page.reload();
  await expect(name).toHaveValue("Panadería Sol");
});
