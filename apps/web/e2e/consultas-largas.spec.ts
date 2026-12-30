import { closeDatabase, createDatabase } from "@mixto/db";
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { ADMIN_DATABASE_URL } from "./env";
import { type APIRequestContext, expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Canceling, long queries through the queue and concurrency per connection (task 11 of F1), through
 * the built app's API and against the walkthroughs' Postgres, with the real connector. Each query
 * carries a mark in its text to find it at the source. The data is made up.
 */
const FUENTE = { nombre: "recorrido_largas", clave: "clave-inventada-de-largas-8841" };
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

/** How many queries with that mark the source is running right now. */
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

interface Trabajo {
  jobId: string;
  status: string;
  cancelRequested: boolean;
  result: { rows: unknown[][] } | null;
  error: { code: string; details?: Record<string, unknown> } | null;
}

async function estado(request: APIRequestContext, jobId: string): Promise<Trabajo> {
  const respuesta = await request.get(`${API}/queries/jobs/${jobId}`);
  expect(respuesta.status()).toBe(200);
  return (await respuesta.json()) as Trabajo;
}

const historial = (id: string) =>
  withDatabase(async (db) => {
    const result = await db.execute<{ status: string }>(
      sql`select status from query_run where id = ${id}`,
    );
    return result.rows.map((row) => row.status);
  });

test("cancelar desde el navegador corta la consulta en la fuente", async ({ page }) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente de consultas largas");
  const marca = "marca_cancelar_directa";

  // Whoever asks leaves after two seconds: the request is cut without a response.
  const pedida = page.request.post(`${API}/queries/run`, {
    data: { connectionId: conexion, text: `select pg_sleep(60), '${marca}' as marca` },
    timeout: 2000,
  });
  await expect(pedida).rejects.toThrow();

  // The source stops running it: it does not stay working until it finishes on its own.
  await hasta(async () => (await activas(marca)) === 0, 8000);
  await hasta(async () => {
    const rows = await withDatabase(
      async (db) => (await db.execute<{ status: string }>(sql`select status from query_run`)).rows,
    );
    return rows.some((row) => row.status === "cancelled");
  }, 8000);
});

test("una consulta larga se pide, se consulta por su número y termina; se puede cancelar", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente de consultas largas");
  const esquema = FUENTE.nombre;

  // It is accepted immediately, without waiting however long it takes.
  const antes = Date.now();
  const pedida = await page.request.post(`${API}/queries/jobs`, {
    data: {
      connectionId: conexion,
      text: `select c.id, e.espera from ${esquema}.cifras c cross join (select pg_sleep(2)::text as espera) e order by c.id`,
    },
  });
  expect(pedida.status()).toBe(202);
  expect(Date.now() - antes).toBeLessThan(1500);
  const trabajo = (await pedida.json()) as Trabajo;
  expect(["queued", "running"]).toContain(trabajo.status);

  // A request that is not valid responds its error on asking, not afterwards.
  const mala = await page.request.post(`${API}/queries/jobs`, {
    data: { connectionId: conexion, text: `delete from ${esquema}.cifras` },
  });
  expect(mala.status()).toBe(400);

  // It finishes through the queue and leaves its result, a single number in the history.
  await hasta(async () => (await estado(page.request, trabajo.jobId)).status === "succeeded");
  const listo = await estado(page.request, trabajo.jobId);
  expect(listo.result?.rows.map((fila) => fila[0])).toEqual([1, 2, 3, 4, 5]);
  expect(await historial(trabajo.jobId)).toEqual(["succeeded"]);

  // A long one that is canceled while it runs: it is cut at the source.
  const marca = "marca_cancelar_larga";
  const otra = await page.request.post(`${API}/queries/jobs`, {
    data: { connectionId: conexion, text: `select pg_sleep(60), '${marca}' as marca` },
  });
  const larga = (await otra.json()) as Trabajo;
  await hasta(async () => (await activas(marca)) === 1);
  const cancelando = await page.request.post(`${API}/queries/jobs/${larga.jobId}/cancel`);
  expect(cancelando.status()).toBe(200);
  await hasta(async () => (await estado(page.request, larga.jobId)).status === "cancelled");
  await hasta(async () => (await activas(marca)) === 0, 8000);
  expect(await historial(larga.jobId)).toEqual(["cancelled"]);
});

test("una conexión con tope 1 atiende de a una, sin que las demás fallen", async ({ page }) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente de consultas largas");
  const tope = await page.request.patch(`${API}/connections/${conexion}`, {
    data: { queryLimits: { maxConcurrent: 1 } },
  });
  expect(tope.status()).toBe(200);
  expect(
    ((await tope.json()) as { connection: { queryLimits: { maxConcurrent: number } } }).connection
      .queryLimits.maxConcurrent,
  ).toBe(1);

  const marca = "marca_de_a_una";
  let pico = 0;
  let mirando = true;
  const vigilante = (async () => {
    while (mirando) {
      pico = Math.max(pico, await activas(marca));
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  })();
  const inicio = Date.now();
  const respuestas = await Promise.all(
    [1, 2, 3].map((n) =>
      page.request.post(`${API}/queries/run`, {
        data: { connectionId: conexion, text: `select pg_sleep(1), '${marca}_${n}' as marca` },
      }),
    ),
  );
  mirando = false;
  await vigilante;
  expect(respuestas.map((r) => r.status())).toEqual([200, 200, 200]);
  // One after another: never two at the same time, and together they take the time of all three.
  expect(pico).toBe(1);
  expect(Date.now() - inicio).toBeGreaterThanOrEqual(2800);
});
