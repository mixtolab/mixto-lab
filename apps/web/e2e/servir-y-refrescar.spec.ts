import type { APIRequestContext, Page } from "@playwright/test";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { borrarFuente, cambiarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * "Servir y refrescar" de punta a punta (tarea 31 de F1, ADR 0111), con la app construida en modo
 * servidor y el conector de Postgres de verdad: se enciende por la ruta y por la pantalla, lo
 * vencido llega marcado y se refresca en segundo plano. Las ventas son inventadas.
 *
 * Lo único que usa tiempo real es esperar a que pase un segundo para que la política de un
 * segundo venza: es un mínimo, no un plazo que una máquina lenta pueda romper.
 */
const FUENTE = { nombre: "recorrido_servir_refrescar", clave: "clave-inventada-servir-5521" };
const ESQUEMA = FUENTE.nombre;
const API = `/api/w/${ESPACIO.direccion}`;

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    ventas: "select n as id, n * 10 as total from generate_series(1, 3) as n",
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});
test.beforeEach(async () => {
  await resetInstallation();
});

interface Respuesta {
  rows: unknown[][];
  origin: string;
  ageSeconds: number | null;
  stale: boolean;
  refresh: "started" | "pending" | "unavailable" | null;
}

async function prepararDataset(page: Page, nombre: string, umbralMb?: number) {
  const conexion = await conectarFuente(page.request, FUENTE, `Conexión de ${nombre}`);
  if (umbralMb !== undefined) {
    // El umbral de aviso de la conexión, como lo pone quien la administra (ADR 0090).
    const puesto = await page.request.patch(`${API}/connections/${conexion}`, {
      data: { queryLimits: { confirmReadMb: umbralMb } },
    });
    expect(puesto.status()).toBe(200);
  }
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: nombre },
  });
  const { id } = (await creado.json()) as { id: string };
  await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: `select id, total from ${ESQUEMA}.ventas order by id`,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  const publicada = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(publicada.status()).toBe(201);
  return id;
}

const correr = async (request: APIRequestContext, dataset: string) => {
  const respuesta = await request.post(`${API}/queries/run`, {
    data: { datasetId: dataset, source: "published" },
  });
  expect(respuesta.status()).toBe(200);
  return (await respuesta.json()) as Respuesta;
};

test("lo vencido llega marcado, y la cola lo refresca sin que nadie lo espere", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(page, "Ventas que se refrescan");

  // Un segundo de vigencia y diez minutos de tolerancia.
  await page.request.put(`${API}/datasets/${dataset}/cache`, {
    data: { policy: { kind: "duration", seconds: 1 } },
  });
  const encendida = await page.request.put(`${API}/datasets/${dataset}/cache/stale`, {
    data: { seconds: 600 },
  });
  expect(encendida.status()).toBe(200);
  expect(await encendida.json()).toMatchObject({
    stale: { seconds: 600, available: true, applies: true, unconfirmedReads: false },
  });
  // Un valor fuera de rango se rechaza y no cambia nada.
  const mala = await page.request.put(`${API}/datasets/${dataset}/cache/stale`, {
    data: { seconds: 604_801 },
  });
  expect(mala.status()).toBe(400);

  // La primera sale de la fuente y no va marcada.
  const primera = await correr(page.request, dataset);
  expect(primera).toMatchObject({ origin: "source", stale: false, refresh: null });
  expect(primera.rows).toHaveLength(3);

  // La fuente cambia y pasa la política: lo vencido llega ya, marcado, con lo de antes.
  await cambiarFuente(FUENTE, "insert into ventas values (4, 40)");
  await page.waitForTimeout(1300);
  const vencida = await correr(page.request, dataset);
  expect(vencida).toMatchObject({ origin: "cache", stale: true, refresh: "started" });
  expect(vencida.rows).toHaveLength(3);
  expect(vencida.ageSeconds).toBeGreaterThanOrEqual(1);

  // La cola (en modo servidor, el mismo proceso) lo recalcula: en un rato llegan las cuatro filas.
  await expect
    .poll(async () => (await correr(page.request, dataset)).rows.length, { timeout: 20_000 })
    .toBe(4);
});

test("la pantalla enciende la opción y el resultado vencido se ve marcado", async ({ page }) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(page, "Ventas con aviso");
  await page.request.put(`${API}/datasets/${dataset}/cache`, {
    data: { policy: { kind: "duration", seconds: 1 } },
  });

  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await page.getByRole("tab", { name: "Caché" }).click();
  await expect(page.getByRole("heading", { name: "Servir y refrescar" })).toBeVisible();
  const opcion = page.getByLabel("Entregar lo vencido mientras se refresca");
  await expect(opcion).not.toBeChecked();
  await opcion.check();
  // Propone una hora.
  await expect(page.getByLabel("Hasta cuánto después de vencido", { exact: true })).toHaveValue(
    "1",
  );
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByText("Guardado.")).toBeVisible();
  const guardada = await page.request.get(`${API}/datasets/${dataset}/cache`);
  expect(await guardada.json()).toMatchObject({ stale: { seconds: 3600 } });

  // Se ejecuta la versión publicada, pasa la política y se ejecuta de nuevo: el resultado es de
  // antes y la pantalla lo dice.
  await page.getByRole("tab", { name: "Resultados" }).click();
  await page.getByLabel("Qué ejecutar").selectOption("published");
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  await expect(page.getByTestId("stale-notice")).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "30" })).toBeVisible();
  await page.waitForTimeout(1300);
  await page.getByRole("button", { name: "Ejecutar", exact: true }).click();
  const aviso = page.getByTestId("stale-notice");
  await expect(aviso).toBeVisible();
  await expect(aviso).toContainText("Resultado anterior");
  await expect(aviso).toContainText("Venció");

  // Apagarla desde la pantalla la deja sin efecto en el pedido siguiente.
  await page.getByRole("tab", { name: "Caché" }).click();
  await page.getByLabel("Entregar lo vencido mientras se refresca").uncheck();
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByText("Guardado.")).toBeVisible();
  expect(await (await page.request.get(`${API}/datasets/${dataset}/cache`)).json()).toMatchObject({
    stale: { seconds: null },
  });
});

test("si el servidor tarda después de ejecutar la publicada, quien ya cambió de pestaña se queda en la que eligió", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(page, "Ventas lentas");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await page.getByLabel("Qué ejecutar").selectOption("published");

  // Después de ejecutar la publicada, el editor vuelve a leer la ficha. Se retiene esa respuesta
  // hasta que la persona ya esté en otra pestaña.
  let soltar = () => {};
  const retenida = new Promise<void>((resolver) => {
    soltar = resolver;
  });
  await page.route(
    (url) => url.pathname === `${API}/datasets/${dataset}`,
    async (route) => {
      await retenida;
      await route.continue();
    },
  );
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });
  await ejecutar.click();
  await expect(page.getByRole("cell", { name: "30" })).toBeVisible();
  const cache = page.getByRole("tab", { name: "Caché" });
  await cache.click();
  await expect(cache).toHaveAttribute("aria-selected", "true");

  soltar();
  // El botón vuelve a «Ejecutar» cuando la ejecución terminó del todo.
  await expect(ejecutar).toBeEnabled();
  await expect(cache).toHaveAttribute("aria-selected", "true");
});

/** Retiene las respuestas de esta ruta. Devuelve con qué soltarlas. */
async function retener(page: Page, ruta: (url: URL) => boolean) {
  let soltar = () => {};
  const retenida = new Promise<void>((resolver) => {
    soltar = resolver;
  });
  await page.route(ruta, async (route) => {
    await retenida;
    await route.continue();
  });
  return soltar;
}

test("quien cambia de pestaña mientras la consulta corre o mientras se vuelve a una versión se queda en la que eligió; quien no cambia pasa a Resultados", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const dataset = await prepararDataset(page, "Ventas que tardan");
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const pestana = (nombre: string) => page.getByRole("tab", { name: nombre });
  const elegida = (nombre: string) =>
    expect(pestana(nombre)).toHaveAttribute("aria-selected", "true");
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });

  // Sin cambiar de pestaña, ejecutar lleva a Resultados desde la que sea.
  await pestana("Caché").click();
  await ejecutar.click();
  await expect(page.getByRole("cell", { name: "30" })).toBeVisible();
  await elegida("Resultados");

  // La consulta se retiene y la persona se va a Caché, con el ratón: ahí se queda.
  const soltarConsulta = await retener(page, (url) => url.pathname === `${API}/queries/run`);
  await ejecutar.click();
  await pestana("Caché").click();
  soltarConsulta();
  // El botón vuelve a «Ejecutar» cuando la ejecución terminó del todo.
  await expect(ejecutar).toBeEnabled();
  await elegida("Caché");

  // Lo mismo al volver a una versión, ahora con el teclado.
  await pestana("Versiones").click();
  const soltarVuelta = await retener(page, (url) => url.pathname.endsWith("/restore"));
  await page.getByRole("button", { name: "Llevar al borrador" }).click();
  // Ejecutar guardó las columnas en el borrador, así que pide confirmar.
  await page.getByRole("button", { name: "Reemplazar el borrador" }).click();
  await pestana("Versiones").press("ArrowRight");
  await elegida("Datos");
  soltarVuelta();
  await expect(page.getByText("La versión 1 está en tu borrador.")).toBeVisible();
  await elegida("Datos");
});

test("en una conexión con umbral de aviso, al encender la opción la pantalla avisa que los refrescos no piden confirmar; sin umbral no avisa", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const sinUmbral = await prepararDataset(page, "Ventas sin umbral");
  const conUmbral = await prepararDataset(page, "Ventas con umbral", 1);
  for (const [dataset, avisa] of [
    [sinUmbral, false],
    [conUmbral, true],
  ] as const) {
    await page.request.put(`${API}/datasets/${dataset}/cache`, {
      data: { policy: { kind: "duration", seconds: 60 } },
    });
    expect(await (await page.request.get(`${API}/datasets/${dataset}/cache`)).json()).toMatchObject(
      {
        stale: { unconfirmedReads: avisa },
      },
    );
    await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
    await page.getByRole("tab", { name: "Caché" }).click();
    await expect(page.getByRole("heading", { name: "Servir y refrescar" })).toBeVisible();
    const opcion = page.getByLabel("Entregar lo vencido mientras se refresca");
    const aviso = page.getByTestId("stale-unconfirmed-reads");
    // Apagada no hay nada que avisar, tenga o no umbral la conexión.
    await expect(opcion).not.toBeChecked();
    await expect(aviso).toHaveCount(0);
    await opcion.check();
    if (avisa) {
      await expect(aviso).toBeVisible();
      await expect(aviso).toContainText("sin pedir esa confirmación");
      await opcion.uncheck();
    }
    await expect(aviso).toHaveCount(0);
  }
});
