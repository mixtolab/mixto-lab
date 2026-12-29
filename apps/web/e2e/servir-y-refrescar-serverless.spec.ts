import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { FLOWS_SERVERLESS, FLOWS_TICK_SECRET } from "./env";
import { expect, test } from "./fixtures";
import { borrarFuente, cambiarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { exigirS3 } from "./servicios";

/**
 * "Serve and refresh" in serverless mode (task 31 of F1, ADR 0111): nothing runs after responding,
 * so the refresh stays in the queue and the scheduler call takes it. What is expired is delivered
 * all the same, marked; the refresh waits its turn and, when it arrives, the next reader receives
 * the new. It is skipped without the test S3 service (`TEST_S3_*`).
 */
const FUENTE = {
  nombre: "recorrido_servir_serverless",
  clave: "clave-inventada-servir-serverless-8841",
};
const API = `/api/w/${ESPACIO.direccion}`;

exigirS3(test);
test.use({ baseURL: FLOWS_SERVERLESS.url });

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas: "select n as id, n * 10 as total from generate_series(1, 3) as n",
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});
test.beforeEach(async () => {
  await resetInstallation(FLOWS_SERVERLESS);
});

interface Respuesta {
  rows: unknown[][];
  origin: string;
  stale: boolean;
  refresh: string | null;
}

test("en serverless el refresco espera a la llamada de tareas, y lo vencido se entrega entretanto", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente serverless");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas serverless" },
  });
  const { id: dataset } = (await creado.json()) as { id: string };
  await page.request.put(`${API}/datasets/${dataset}/draft`, {
    data: {
      query: `select id, total from ${FUENTE.nombre}.ventas order by id`,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  await page.request.post(`${API}/datasets/${dataset}/versions`, { data: { publish: true } });
  await page.request.put(`${API}/datasets/${dataset}/cache`, {
    data: { policy: { kind: "duration", seconds: 1 } },
  });
  expect(
    (
      await page.request.put(`${API}/datasets/${dataset}/cache/stale`, { data: { seconds: 600 } })
    ).status(),
  ).toBe(200);
  const correr = async () => {
    const respuesta = await page.request.post(`${API}/queries/run`, {
      data: { datasetId: dataset, source: "published" },
    });
    expect(respuesta.status()).toBe(200);
    return (await respuesta.json()) as Respuesta;
  };
  const trabajos = () =>
    withDatabase(
      async (db) =>
        (
          await db.execute<{ status: string }>(
            sql`select status from query_job where refresh_key is not null`,
          )
        ).rows.map((row) => row.status),
      FLOWS_SERVERLESS,
    );

  expect(await correr()).toMatchObject({ origin: "source", stale: false, refresh: null });
  await cambiarFuente(FUENTE, "insert into ventas values (4, 40)");
  await page.waitForTimeout(1300);

  // What is expired arrives at once; the refresh stays in the queue and nobody runs it on its own.
  const vencida = await correr();
  expect(vencida).toMatchObject({ origin: "cache", stale: true, refresh: "started" });
  expect(vencida.rows).toHaveLength(3);
  expect(await trabajos()).toEqual(["queued"]);
  // Another reader does not enqueue another.
  expect(await correr()).toMatchObject({ stale: true, refresh: "pending" });
  expect(await trabajos()).toEqual(["queued"]);

  // The scheduler call takes the refresh and finishes it.
  const tick = await page.request.post("/api/internal/tick", {
    headers: { authorization: `Bearer ${FLOWS_TICK_SECRET}` },
    timeout: 60_000,
  });
  expect(tick.status()).toBe(200);
  expect(await trabajos()).toEqual(["succeeded"]);
  expect((await correr()).rows).toHaveLength(4);
});
