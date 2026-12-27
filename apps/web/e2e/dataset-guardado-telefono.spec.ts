import { abrirGuardado, prepararDataset } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque } from "./helpers";

/**
 * La pestaña "Guardado" del editor en teléfono (390×844): se usa entera sin que la página se
 * ensanche, también con un límite mal escrito y con una copia hecha. Las ventas son inventadas.
 */
const FUENTE = { nombre: "recorrido_guardado_tel", clave: "clave-inventada-guardado-7714" };

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
  await crearFuente(FUENTE, {
    ventas: "select n as id, n * 10 as total from generate_series(1, 3) as n",
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test("se elige, se refresca y se lee sin que la página se ensanche", async ({ page }) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(page, FUENTE, "Ventas en teléfono");
  const cabe = async () => {
    const [ancho, ventana] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      window.innerWidth,
    ]);
    expect(ancho).toBeLessThanOrEqual(ventana ?? 0);
  };
  await abrirGuardado(page, dataset);
  await page.getByRole("radio", { name: /^Guardado/ }).check();
  await cabe();
  const filas = page.getByLabel("Tope de filas");
  await filas.fill("0");
  await expect(filas).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Guardar cambios" })).toBeDisabled();
  await filas.fill("");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await page.getByRole("button", { name: "Refrescar ahora" }).click();
  await expect(page.getByText("Copia al día.")).toBeVisible();
  await cabe();

  // Quien ve solo una parte de los datos lo encuentra explicado y no puede cambiarlo. Aquí se cambia
  // lo que responde el servidor; quién está en ese caso lo prueba `saved-datasets.test.ts`.
  await page.route("**/saved", async (route) => {
    const response = await route.fetch();
    const saved = await response.json();
    const copy = { ...saved.copy, rowCount: null, bytes: null, sizesWithheld: true };
    await route.fulfill({
      response,
      json: { ...saved, mayChange: false, workspaceBytesUsed: null, copy },
    });
  });
  await abrirGuardado(page, dataset);
  await expect(page.getByRole("note").filter({ hasText: "todos los datos" })).toBeVisible();
  await expect(page.getByRole("radio", { name: /^En vivo/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Refrescar ahora" })).toBeDisabled();
  await expect(page.getByText("No se muestra cuántas filas tiene")).toBeVisible();
  await expect(page.getByTestId("saved-copy").locator("dd")).toHaveCount(2);
  await cabe();
});
