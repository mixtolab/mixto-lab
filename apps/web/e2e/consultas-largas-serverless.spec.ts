import { closeDatabase, createDatabase } from "@mixto/db";
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import {
  ADMIN_DATABASE_URL,
  FLOWS_SERVERLESS,
  FLOWS_SERVERLESS_REQUEST_SECONDS,
  FLOWS_TICK_SECRET,
} from "./env";
import { type APIRequestContext, expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { exigirS3 } from "./servicios";

/**
 * Consultas largas en modo serverless (tarea 11 de F1): la app corre con `RUN_MODE=serverless` y
 * los archivos en un servicio S3, así que nada corre después de responder. La consulta la toma y
 * la corre la llamada del programador a `/api/internal/tick`, que dura lo que dure la consulta;
 * se cancela desde otra petición. Se salta sin el servicio S3 de las pruebas (`TEST_S3_*`).
 *
 * Con `FLOWS_LARGA_SEGUNDOS` se alarga la consulta (por defecto, unos segundos): la medición de
 * varios minutos de la condición de terminada se hace con 190.
 */
const FUENTE = { nombre: "recorrido_serverless", clave: "clave-inventada-serverless-3309" };
const API = `/api/w/${ESPACIO.direccion}`;
const SEGUNDOS = Number(process.env.FLOWS_LARGA_SEGUNDOS ?? "6");

exigirS3(test);
test.use({ baseURL: FLOWS_SERVERLESS.url });
test.setTimeout((SEGUNDOS + 60) * 1000);

test.beforeAll(async () => {
  await crearFuente(FUENTE, { cifras: "select n as id from generate_series(1, 5) as n" });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});
test.beforeEach(async () => {
  await resetInstallation(FLOWS_SERVERLESS);
});

// Los resultados quedan en un servicio S3 que otras pruebas comparten: se deja vencer lo que esta
// dejó y la propia llamada de tareas lo borra, como lo haría en una instalación.
test.afterEach(async ({ request }) => {
  await withDatabase(
    async (db) =>
      db.execute(
        sql`update query_job set expires_at = now() - interval '1 second' where expires_at is not null`,
      ),
    FLOWS_SERVERLESS,
  );
  const limpieza = await llamarTareas(request);
  expect(((await limpieza.json()) as RespuestaTareas).queryJobs?.expired).toBeGreaterThanOrEqual(0);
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

/** La llamada del programador: responde cuando terminan las consultas que tomó. */
function llamarTareas(request: APIRequestContext) {
  return request.post("/api/internal/tick", {
    headers: { authorization: `Bearer ${FLOWS_TICK_SECRET}` },
    timeout: (SEGUNDOS + 45) * 1000,
  });
}

interface RespuestaTareas {
  queryJobs?: {
    claimed: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    expired: number;
  };
}

const historial = (id: string) =>
  withDatabase(
    async (db) =>
      (
        await db.execute<{ status: string }>(sql`select status from query_run where id = ${id}`)
      ).rows.map((row) => row.status),
    FLOWS_SERVERLESS,
  );

test("una consulta larga espera a la llamada de tareas y termina dentro de ella", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente serverless");
  const marca = "marca_serverless_larga";
  const texto = `select c.id, e.espera, '${marca}' as marca from ${FUENTE.nombre}.cifras c cross join (select pg_sleep(${SEGUNDOS})::text as espera) e order by c.id`;

  // La misma consulta, esperando la respuesta, no cabe en el tiempo de una petición (revisión).
  expect(SEGUNDOS).toBeGreaterThan(FLOWS_SERVERLESS_REQUEST_SECONDS);
  const directa = await page.request.post(`${API}/queries/run`, {
    data: { connectionId: conexion, text: texto },
  });
  expect(directa.ok()).toBe(false);
  expect(
    ((await directa.json()) as { error: { details?: Record<string, unknown> } }).error.details,
  ).toMatchObject({ limit: "time" });
  await hasta(async () => (await activas(marca)) === 0, 8000);

  const pedida = await page.request.post(`${API}/queries/jobs`, {
    data: { connectionId: conexion, text: texto, limits: { timeoutMs: (SEGUNDOS + 30) * 1000 } },
  });
  expect(pedida.status()).toBe(202);
  const trabajo = (await pedida.json()) as Trabajo;

  // Sin proceso que corra después de responder, nadie la toma hasta que llame el programador.
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect((await estado(page.request, trabajo.jobId)).status).toBe("queued");
  expect(await activas(marca)).toBe(0);

  // La llamada del programador la toma, la corre y responde cuando termina.
  const inicio = Date.now();
  const tareas = await llamarTareas(page.request);
  expect(tareas.status()).toBe(200);
  expect(((await tareas.json()) as RespuestaTareas).queryJobs).toMatchObject({
    claimed: 1,
    succeeded: 1,
  });
  expect(Date.now() - inicio).toBeGreaterThanOrEqual(SEGUNDOS * 1000 - 500);

  const listo = await estado(page.request, trabajo.jobId);
  expect(listo.status).toBe("succeeded");
  expect(listo.result?.rows.map((fila) => fila[0])).toEqual([1, 2, 3, 4, 5]);
  expect(await historial(trabajo.jobId)).toEqual(["succeeded"]);
});

test("se cancela mientras la llamada de tareas la corre, desde otra petición", async ({ page }) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente serverless");
  const marca = "marca_serverless_cancelar";

  const pedida = await page.request.post(`${API}/queries/jobs`, {
    data: { connectionId: conexion, text: `select pg_sleep(3600), '${marca}' as marca` },
  });
  expect(pedida.status()).toBe(202);
  const trabajo = (await pedida.json()) as Trabajo;

  const tareas = llamarTareas(page.request);
  await hasta(async () => (await activas(marca)) === 1);
  expect((await estado(page.request, trabajo.jobId)).status).toBe("running");

  const cancelando = await page.request.post(`${API}/queries/jobs/${trabajo.jobId}/cancel`);
  expect(cancelando.status()).toBe(200);
  expect(((await cancelando.json()) as Trabajo).cancelRequested).toBe(true);

  // La llamada de tareas ve la marca, corta la consulta en la fuente y responde.
  const respuesta = await tareas;
  expect(((await respuesta.json()) as RespuestaTareas).queryJobs).toMatchObject({
    claimed: 1,
    cancelled: 1,
  });
  expect((await estado(page.request, trabajo.jobId)).status).toBe("cancelled");
  await hasta(async () => (await activas(marca)) === 0, 8000);
  expect(await historial(trabajo.jobId)).toEqual(["cancelled"]);
});
