import { abrirGuardado, prepararDataset } from "./dataset-guardado";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, cambiarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * A dataset that reads from another, end to end (F4 task 4, ADR 0275), with the built app, the
 * Postgres connector and the real store: the origin is chosen on screen, the query is written over
 * its copy, it is published, saved and the chain refreshed. The sales are made up.
 */
const FUENTE = { nombre: "recorrido_encadenado", clave: "clave-inventada-encadenado-4418" };

/** Runs the open editor's draft, saves a version and publishes it. */
async function publicarEnElEditor(page: Page, numero: number): Promise<void> {
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: "Guardar versión" }).click();
  const formulario = page.getByRole("form", { name: "Guardar una versión" });
  await formulario.getByLabel("Publicarla ahora").check();
  await formulario.getByRole("button", { name: "Guardar versión" }).click();
  await expect(page.getByText(`Ahora los lectores ven la versión ${numero}.`)).toBeVisible();
}

test.beforeEach(async () => {
  await resetInstallation();
  await crearFuente(FUENTE, {
    ventas: "select n as id, n * 10 as total from generate_series(1, 3) as n",
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test("se elige el origen, se escribe sobre su copia y se refresca la cadena", async ({ page }) => {
  await completarPrimerArranque(page);
  const base = await prepararDataset(
    page,
    FUENTE,
    "Ventas base",
    `select id, total from ${FUENTE.nombre}.ventas order by id`,
  );
  // It is run and published in the editor: that way the published version carries its measured
  // columns.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${base}`);
  await publicarEnElEditor(page, 2);
  await abrirGuardado(page, base);
  await page.getByRole("radio", { name: /^Guardado/ }).check();
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados.")).toBeVisible();
  await page.getByRole("button", { name: "Refrescar ahora" }).click();
  await expect(page.getByText("Copia al día.")).toBeVisible();

  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Ventas encadenadas");
  await page.getByLabel("Conexión").selectOption({ label: "Datos guardados de otros datasets" });
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
  const hijo = page.url().split("/").at(-1) ?? "";
  await expect(page.getByText("Lee datos guardados de otros datasets")).toBeVisible();

  // Opens on «Orígenes», because it does not read from anything yet.
  await expect(page.getByRole("tab", { name: "Orígenes" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("button", { name: "Agregar origen" }).click();
  await expect(page.getByLabel("Nombre en la consulta")).toHaveValue("ventas_base");
  await expect(page.getByText("Columnas: id, total")).toBeVisible();

  const consulta = page.getByRole("textbox", { name: "Texto de la consulta" });
  await consulta.click();
  await page.keyboard.insertText("select id, total * 2 as doble from ventas_base order by id");
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await expect(page.getByRole("cell", { name: "60", exact: true })).toBeVisible();
  await publicarEnElEditor(page, 1);

  await page.getByRole("tab", { name: "Guardado" }).click();
  await page.getByRole("radio", { name: /^Guardado/ }).check();
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados.")).toBeVisible();

  // The source changes; the chain is refreshed whole, the origin first.
  await cambiarFuente(FUENTE, "insert into ventas values (4, 40)");
  await expect(page.getByLabel("Qué refrescar")).toHaveValue("all");
  await page.getByRole("button", { name: "Refrescar 2 datasets" }).click();
  const avance = page.getByRole("list", { name: "Avance del refresco" });
  await expect(avance.getByRole("listitem")).toHaveText([
    "Ventas baseAl día.",
    "Ventas encadenadasAl día.",
  ]);
  const respuesta = await page.request.post(`/api/w/${ESPACIO.direccion}/queries/run`, {
    data: { datasetId: hijo, source: "published" },
  });
  expect(respuesta.status()).toBe(200);
  expect(((await respuesta.json()) as { rows: unknown[] }).rows).toHaveLength(4);
});
