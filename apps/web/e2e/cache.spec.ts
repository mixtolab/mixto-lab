import { resetInstallation } from "./db";
import { FLOWS_TICK_SECRET } from "./env";
import { expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { openPanel, wayTo } from "./table";

/**
 * The result cache end to end (task 10 of F1, ADR 0041), through the built app's API and from the
 * editor's Cache tab, against the walkthroughs' Postgres and with the real Postgres connector. The
 * sales are made up.
 *
 * The test of the twenty requests with two instances is in `query-cache.test.ts`, which brings up
 * the two instances and counts the queries the source receives. Here what is only seen with the app
 * assembled is tested: choosing the policy by the route and by the screen, and that what the cache
 * responds carries its origin, its age and its expiry.
 */
const FUENTE = { nombre: "recorrido_cache", clave: "clave-inventada-de-cache-7731" };
const ESQUEMA = FUENTE.nombre;

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas: "select n as id, n * 10 as total from generate_series(1, 20) as n",
  });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

const API = `/api/w/${ESPACIO.direccion}`;

interface Respuesta {
  rows: unknown[][];
  origin: string;
  ageSeconds: number | null;
  expiresAt: string | null;
}

test("la política se elige por la ruta y por la pantalla, y lo guardado se entrega de la caché", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas para caché");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas en caché" },
  });
  const { id: dataset } = (await creado.json()) as { id: string };
  await page.request.put(`${API}/datasets/${dataset}/draft`, {
    data: {
      query: `select id, total from ${ESQUEMA}.ventas order by id`,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  const publicada = await page.request.post(`${API}/datasets/${dataset}/versions`, {
    data: { publish: true },
  });
  expect(publicada.status()).toBe(201);

  const correr = async (source: "published" | "draft" = "published") => {
    const respuesta = await page.request.post(`${API}/queries/run`, {
      data: { datasetId: dataset, source },
    });
    expect(respuesta.status()).toBe(200);
    return (await respuesta.json()) as Respuesta;
  };
  const cache = (policy: unknown) =>
    page.request.put(`${API}/datasets/${dataset}/cache`, { data: { policy } });

  // Without a policy anywhere, the installation saves nothing: everything as before.
  const inicial = await page.request.get(`${API}/datasets/${dataset}/cache`);
  expect(await inicial.json()).toMatchObject({
    own: null,
    effective: { policy: { kind: "none" }, source: "installation" },
  });
  expect((await correr()).origin).toBe("source");
  expect((await correr()).origin).toBe("source");

  // By duration: the first comes from the source, the next from the cache, with its expiry.
  const elegida = await cache({ kind: "duration", seconds: 600 });
  expect(elegida.status()).toBe(200);
  expect(await elegida.json()).toMatchObject({
    own: { kind: "duration", seconds: 600 },
    effective: { source: "dataset" },
  });
  const primera = await correr();
  const segunda = await correr();
  expect([primera.origin, segunda.origin]).toEqual(["source", "cache"]);
  expect(segunda.rows).toEqual(primera.rows);
  expect(segunda.ageSeconds).toBeGreaterThanOrEqual(0);
  expect(segunda.expiresAt).not.toBeNull();
  expect(new Date(segunda.expiresAt ?? "").getTime()).toBeGreaterThan(Date.now());

  // The draft never enters the cache.
  expect((await correr("draft")).origin).toBe("source");
  expect((await correr("draft")).origin).toBe("source");

  // A policy that is not valid is rejected, with the field, and does not change the one there was.
  const mala = await cache({ kind: "duration", seconds: 0 });
  expect(mala.status()).toBe(400);
  expect((await correr()).origin).toBe("cache");

  // From the screen: how it is read says which applies and lets another be chosen.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const reading = await openPanel(page, "reading");
  await expect(reading.getByText("cada 10 minutos")).toBeVisible();
  await reading.getByLabel("Se lee de nuevo").selectOption("manual");
  await reading.getByRole("button", { name: "Guardar cada cuánto" }).click();
  await expect(reading.getByText("Guardado.")).toBeVisible();
  // The line over the rows says it too.
  await expect(wayTo(page, "reading")).toHaveText("solo a pedido");
  const manual = await page.request.get(`${API}/datasets/${dataset}/cache`);
  expect(await manual.json()).toMatchObject({ own: { kind: "manual" } });
  // With the manual policy what is saved does not expire by time: it comes from the cache and
  // without expiry.
  await correr();
  expect(await correr()).toMatchObject({ origin: "cache", expiresAt: null });

  // Without cache: it queries the source again every time.
  await cache({ kind: "none" });
  expect((await correr()).origin).toBe("source");
  expect((await correr()).origin).toBe("source");
});

test("invalidar a mano por la pantalla y por la API, y precalentar por la cola, dejan su rastro en la auditoría", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Ventas para invalidar");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas a mano" },
  });
  const { id: dataset } = (await creado.json()) as { id: string };
  await page.request.put(`${API}/datasets/${dataset}/draft`, {
    data: {
      query: `select id, total from ${ESQUEMA}.ventas order by id`,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  expect(
    (
      await page.request.post(`${API}/datasets/${dataset}/versions`, { data: { publish: true } })
    ).status(),
  ).toBe(201);
  await page.request.put(`${API}/datasets/${dataset}/cache`, {
    data: { policy: { kind: "manual" } },
  });
  const correr = async () => {
    const respuesta = await page.request.post(`${API}/queries/run`, {
      data: { datasetId: dataset, source: "published" },
    });
    expect(respuesta.status()).toBe(200);
    return (await respuesta.json()) as Respuesta;
  };
  const tick = () =>
    page.request.post("/api/internal/tick", {
      headers: { authorization: `Bearer ${FLOWS_TICK_SECRET}` },
    });

  expect((await correr()).origin).toBe("source");
  expect((await correr()).origin).toBe("cache");

  // From how it is read: forget what is kept of this table. The next query goes back to the source.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await openPanel(page, "reading");
  await page.getByRole("button", { name: "Olvidar lo guardado" }).click();
  await expect(page.getByText("Se olvidó lo guardado.")).toBeVisible();
  expect((await correr()).origin).toBe("source");
  expect((await correr()).origin).toBe("cache");

  // Through the API: the connection and the whole workspace.
  const porConexion = await page.request.post(`${API}/connections/${conexion}/cache/invalidate`);
  expect(porConexion.status()).toBe(200);
  expect(await porConexion.json()).toMatchObject({ scope: "connection" });
  expect((await correr()).origin).toBe("source");
  expect((await page.request.post(`${API}/cache/invalidate`)).status()).toBe(200);
  expect((await correr()).origin).toBe("source");
  // A dataset that does not exist in the workspace: it is not found and leaves no trace.
  const ajeno = await page.request.post(
    `${API}/datasets/00000000-0000-7000-8000-000000000000/cache/invalidate`,
  );
  expect(ajeno.status()).toBe(404);

  // Prewarming: turned on from the screen, the queue recalculates what was invalidated and the next
  // reader receives it from the cache without touching the source.
  await page.reload();
  await openPanel(page, "reading");
  const ahead = page.getByLabel("Leerla apenas vence, sin esperar a que alguien la abra");
  await ahead.click();
  await expect(page.getByText("Guardado.")).toBeVisible();
  await expect(ahead).toBeChecked();
  await page.request.post(`${API}/cache/invalidate`);
  expect((await tick()).status()).toBe(200);
  expect((await correr()).origin).toBe("cache");

  // Everything was left in the audit: four invalidations (dataset, connection, everything and the
  // one before the prewarming) and the prewarming change.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(filas.filter({ hasText: /^Caché invalidada$/ })).toHaveCount(4);
  await expect(filas.filter({ hasText: /^Precalentado de una tabla cambiado$/ })).toHaveCount(1);
});
