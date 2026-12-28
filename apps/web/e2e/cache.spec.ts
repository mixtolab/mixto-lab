import { resetInstallation } from "./db";
import { FLOWS_TICK_SECRET } from "./env";
import { expect, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * La caché de resultados de punta a punta (tarea 10 de F1, ADR 0041), por la API de la app
 * construida y desde la pestaña Caché del editor, contra el Postgres de los recorridos y con el
 * conector de Postgres de verdad. Las ventas son inventadas.
 *
 * La prueba de las veinte peticiones con dos instancias está en `query-cache.test.ts`, que
 * levanta las dos instancias y cuenta las consultas que recibe la fuente. Aquí se prueba lo que
 * solo se ve con la app armada: elegir la política por la ruta y por la pantalla, y que lo que
 * responde la caché lleve su origen, su antigüedad y su vencimiento.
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

  // Sin política en ningún lado, la instalación no guarda nada: todo como antes.
  const inicial = await page.request.get(`${API}/datasets/${dataset}/cache`);
  expect(await inicial.json()).toMatchObject({
    own: null,
    effective: { policy: { kind: "none" }, source: "installation" },
  });
  expect((await correr()).origin).toBe("source");
  expect((await correr()).origin).toBe("source");

  // Por duración: la primera sale de la fuente, la siguiente de la caché, con su vencimiento.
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

  // El borrador nunca entra a la caché.
  expect((await correr("draft")).origin).toBe("source");
  expect((await correr("draft")).origin).toBe("source");

  // Una política que no es válida se rechaza, con el campo, y no cambia la que había.
  const mala = await cache({ kind: "duration", seconds: 0 });
  expect(mala.status()).toBe(400);
  expect((await correr()).origin).toBe("cache");

  // Desde la pantalla: la pestaña Caché dice cuál rige y deja elegir otra.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await page.getByRole("tab", { name: "Caché" }).click();
  await expect(page.getByText("vale 10 minutos")).toBeVisible();
  await page.getByLabel("Política de este dataset").selectOption("manual");
  await page.getByRole("button", { name: "Guardar política" }).click();
  await expect(page.getByText("Política guardada.")).toBeVisible();
  const manual = await page.request.get(`${API}/datasets/${dataset}/cache`);
  expect(await manual.json()).toMatchObject({ own: { kind: "manual" } });
  // Con la política manual lo guardado no vence por tiempo: sale de la caché y sin vencimiento.
  await correr();
  expect(await correr()).toMatchObject({ origin: "cache", expiresAt: null });

  // Sin caché: vuelve a consultar la fuente cada vez.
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

  // Desde la pestaña Caché: invalidar este dataset. La siguiente consulta vuelve a la fuente.
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await page.getByRole("tab", { name: "Caché" }).click();
  await page.getByRole("button", { name: "Invalidar la caché de este dataset" }).click();
  await expect(page.getByText("Caché invalidada.")).toBeVisible();
  expect((await correr()).origin).toBe("source");
  expect((await correr()).origin).toBe("cache");

  // Por la API: la conexión y todo el espacio.
  const porConexion = await page.request.post(`${API}/connections/${conexion}/cache/invalidate`);
  expect(porConexion.status()).toBe(200);
  expect(await porConexion.json()).toMatchObject({ scope: "connection" });
  expect((await correr()).origin).toBe("source");
  expect((await page.request.post(`${API}/cache/invalidate`)).status()).toBe(200);
  expect((await correr()).origin).toBe("source");
  // Un dataset que no existe en el espacio: no se encuentra y no deja rastro.
  const ajeno = await page.request.post(
    `${API}/datasets/00000000-0000-7000-8000-000000000000/cache/invalidate`,
  );
  expect(ajeno.status()).toBe(404);

  // Precalentado: encendido desde la pantalla, la cola recalcula lo invalidado y el siguiente
  // lector lo recibe de la caché sin tocar la fuente.
  await page.reload();
  await page.getByRole("tab", { name: "Caché" }).click();
  await page.getByLabel("Precalentar este dataset").click();
  await expect(page.getByText("Precalentado guardado.")).toBeVisible();
  await expect(page.getByLabel("Precalentar este dataset")).toBeChecked();
  await page.request.post(`${API}/cache/invalidate`);
  expect((await tick()).status()).toBe(200);
  expect((await correr()).origin).toBe("cache");

  // Todo quedó en la auditoría: cuatro invalidaciones (dataset, conexión, todo y la de antes del
  // precalentado) y el cambio de precalentado.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  const filas = page.getByRole("paragraph");
  await expect(filas.filter({ hasText: /^Caché invalidada$/ })).toHaveCount(4);
  await expect(filas.filter({ hasText: /^Precalentado de un dataset cambiado$/ })).toHaveCount(1);
});
