import { closeDatabase, createDatabase } from "@mixto/db";
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { ADMIN_DATABASE_URL } from "./env";
import { expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { showQuery } from "./table";

/**
 * Canceling and running in the background from the dataset editor (task 11 of F1). The dataset is
 * built through the API to go straight to what is tested. The data is made up.
 */
const FUENTE = { nombre: "recorrido_largas_ui", clave: "clave-inventada-de-largas-ui-5521" };
const API = `/api/w/${ESPACIO.direccion}`;

test.beforeAll(async () => {
  await crearFuente(FUENTE, { cifras: "select n as id from generate_series(1, 5) as n" });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});
test.beforeEach(async () => {
  await resetInstallation();
});

async function activas(marca: string): Promise<number> {
  const db = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    const result = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity
          where state = 'active' and pid <> pg_backend_pid() and query like ${`%${marca}%`}`,
    );
    return result.rows[0]?.n ?? 0;
  } finally {
    await closeDatabase(db);
  }
}

async function hasta(condicion: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (await condicion()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("se acabó la espera");
}

async function datasetConConsulta(
  page: import("@playwright/test").Page,
  consulta: string,
): Promise<string> {
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente del editor");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Cifras largas", description: null, folder: null },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const guardado = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: consulta,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  expect(guardado.status()).toBe(200);
  return id;
}

test("el editor ejecuta en segundo plano y muestra el resultado", async ({ page }) => {
  await completarPrimerArranque(page);
  const id = await datasetConConsulta(
    page,
    `select c.id, e.espera from ${FUENTE.nombre}.cifras c cross join (select pg_sleep(1)::text as espera) e order by c.id`,
  );
  await page.goto(`${API.replace("/api", "")}/datasets/${id}`);
  await showQuery(page);
  await page.getByRole("button", { name: "Ejecutar en segundo plano" }).click();
  await expect(page.getByRole("button", { name: "Ejecutando en segundo plano…" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancelar" })).toBeVisible();
  // It finishes through the queue and the result appears in the grid.
  await expect(page.getByRole("button", { name: "Ejecutar en segundo plano" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("cell", { name: "5", exact: true })).toBeVisible();
});

test("el botón cancelar corta la consulta en la fuente, directa o en segundo plano", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const directa = "marca_editor_directa";
  const id = await datasetConConsulta(page, `select pg_sleep(60), '${directa}' as marca`);
  await page.goto(`${API.replace("/api", "")}/datasets/${id}`);
  await showQuery(page);

  // Opening the table already reads it, as any other that costs nothing to look at: it is stopped
  // like the ones that are asked for, and leaves the source free.
  await hasta(async () => (await activas(directa)) === 1);
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByText("La lectura se detuvo.")).toBeVisible();
  await hasta(async () => (await activas(directa)) === 0, 8000);

  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await hasta(async () => (await activas(directa)) === 1);
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByText("La ejecución se canceló.")).toBeVisible();
  await hasta(async () => (await activas(directa)) === 0, 8000);

  // In the background: the queue is asked to cancel, which cuts the query at the source.
  const larga = "marca_editor_larga";
  await page.getByRole("textbox", { name: "Texto de la consulta" }).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(`select pg_sleep(60), '${larga}' as marca`);
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByText("Borrador guardado.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Ejecutar en segundo plano" }).click();
  await hasta(async () => (await activas(larga)) === 1);
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByText("La ejecución se canceló.")).toBeVisible({ timeout: 15_000 });
  await hasta(async () => (await activas(larga)) === 0, 8000);

  const estados = await withDatabase(async (db) =>
    (
      await db.execute<{ status: string }>(sql`select status from query_run order by created_at`)
    ).rows.map((row) => row.status),
  );
  expect(estados).toEqual(["cancelled", "cancelled", "cancelled"]);
});
