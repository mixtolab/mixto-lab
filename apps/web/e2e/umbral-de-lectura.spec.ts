import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, cambiarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * El umbral de aviso de lectura de una conexión (tarea 30, ADR 0090), contra un Postgres de
 * verdad. Una tabla grande (el plan de la fuente calcula varios megabytes) y una chica. El umbral
 * lo hace cumplir el motor: con el umbral puesto, lo que lo alcanza no se ejecuta hasta que se
 * confirma, se pida desde la pantalla o llamando directo a la ruta; sin umbral, o bajo el umbral,
 * ejecuta directo; cancelar no ejecuta nada; y un editor abierto antes de que se pusiera el
 * umbral también se detiene.
 */
const FUENTE = { nombre: "recorrido_umbral", clave: "clave-inventada-de-umbral-5521" };
const CONEXION = "Fuente con umbral";
// Sin filtro: lo que el plan calcula no depende de que la tabla tenga estadísticas. Los recorridos
// cortan el resultado en 20 filas, y eso no cambia lo que la fuente estima leer.
const GRANDE = "select n, texto from grande";
const CHICA = "select n from chica";

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    grande: "select g as n, repeat('x', 60) as texto from generate_series(1, 60000) as g",
    chica: "select 1 as n",
  });
  // Con las estadísticas puestas: el recorrido no depende de que el autovacuum no haya pasado.
  await cambiarFuente(FUENTE, "analyze grande");
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

const consulta = (page: Page) => page.getByRole("textbox", { name: "Texto de la consulta" });
const confirmacion = (page: Page) =>
  page.getByText("Esta consulta puede leer mucho: confírmala antes de ejecutar", { exact: true });

async function reemplazarConsulta(page: Page, texto: string): Promise<void> {
  await consulta(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(texto);
}

test("el umbral de la conexión: confirmar lo que lo alcanza, ejecutar directo lo demás, y cancelar no ejecuta", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexionId = await conectarFuente(page.request, FUENTE, CONEXION);

  // Se pone el umbral (1 MB) como lo haría quien administra la conexión.
  const puesto = await page.request.patch(`/api/w/${ESPACIO.direccion}/connections/${conexionId}`, {
    data: { queryLimits: { confirmReadMb: 1 } },
  });
  expect(puesto.status()).toBe(200);

  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Con umbral");
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });

  // Lo que llega al umbral se detiene y se muestra con su costo: nada se ejecutó todavía.
  await reemplazarConsulta(page, GRANDE);
  await ejecutar.click();
  await expect(confirmacion(page)).toBeVisible();
  await expect(page.getByText(/^Leería unos .*lo estima la fuente/)).toBeVisible();
  await expect(page.getByText(/^La conexión pide confirmar desde/)).toBeVisible();
  await expect(page.getByText("Ejecuta la consulta para ver sus filas aquí.")).toBeVisible();

  // Cancelar no ejecuta nada.
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(confirmacion(page)).toHaveCount(0);

  // Llamar directo a la ruta, sin pasar por la pantalla, tampoco ejecuta: el motor responde con
  // lo que estima la fuente y el umbral, y espera lo aceptado.
  const datasetId = new URL(page.url()).pathname.split("/").pop() ?? "";
  const pedido = { datasetId, source: "draft", params: {} };
  const directa = await page.request.post(`/api/w/${ESPACIO.direccion}/queries/run`, {
    data: pedido,
  });
  expect(directa.status()).toBe(409);
  const rechazo = (await directa.json()) as {
    error: { details: { reason: string; estimatedBytesRead: number; confirmReadBytes: number } };
  };
  expect(rechazo.error.details).toMatchObject({
    reason: "read_confirmation_required",
    confirmReadBytes: 1024 * 1024,
    withheld: false,
  });
  expect(rechazo.error.details.estimatedBytesRead).toBeGreaterThanOrEqual(1024 * 1024);
  // Aceptar menos de lo que lee no alcanza.
  const corta = await page.request.post(`/api/w/${ESPACIO.direccion}/queries/run`, {
    data: { ...pedido, confirmRead: { bytesRead: 1024 * 1024 } },
  });
  expect(corta.status()).toBe(409);
  // Por la cola pasa lo mismo: la consulta larga termina rechazada, sin ejecutarse.
  const larga = await page.request.post(`/api/w/${ESPACIO.direccion}/queries/jobs`, {
    data: pedido,
  });
  expect(larga.status()).toBe(202);
  const { jobId } = (await larga.json()) as { jobId: string };
  await expect
    .poll(async () => {
      const visto = await page.request.get(`/api/w/${ESPACIO.direccion}/queries/jobs/${jobId}`);
      const trabajo = (await visto.json()) as {
        status: string;
        error: { details?: { reason?: string } } | null;
      };
      return `${trabajo.status}:${trabajo.error?.details?.reason ?? ""}`;
    })
    .toBe("failed:read_confirmation_required");

  // Nada de eso se ejecutó: el historial sigue vacío.
  await page.getByRole("tab", { name: "Ejecuciones" }).click();
  await expect(
    page.getByText("Este dataset todavía no tiene ejecuciones con estos filtros."),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Resultados" }).click();

  // Confirmar ejecuta lo pedido.
  await ejecutar.click();
  await expect(confirmacion(page)).toBeVisible();
  await page.getByRole("button", { name: "Ejecutar", exact: true }).last().click();
  await expect(page.getByText(/^20 filas/)).toBeVisible();
  await expect(confirmacion(page)).toHaveCount(0);

  // Bajo el umbral ejecuta directo, sin pedir nada.
  await reemplazarConsulta(page, CHICA);
  await ejecutar.click();
  await expect(page.getByText("1 fila", { exact: true })).toBeVisible();
  await expect(confirmacion(page)).toHaveCount(0);

  // Sin umbral, lo grande también ejecuta directo.
  const quitado = await page.request.patch(
    `/api/w/${ESPACIO.direccion}/connections/${conexionId}`,
    {
      data: { queryLimits: { confirmReadMb: null } },
    },
  );
  expect(quitado.status()).toBe(200);
  await page.reload();
  await reemplazarConsulta(page, GRANDE);
  await ejecutar.click();
  await expect(page.getByText(/^20 filas/)).toBeVisible();
  await expect(confirmacion(page)).toHaveCount(0);

  // El editor quedó abierto sin umbral. Quien administra la conexión lo pone ahora: sin recargar
  // nada, la ejecución siguiente también se detiene, porque el umbral que vale es el del motor.
  const repuesto = await page.request.patch(
    `/api/w/${ESPACIO.direccion}/connections/${conexionId}`,
    {
      data: { queryLimits: { confirmReadMb: 1 } },
    },
  );
  expect(repuesto.status()).toBe(200);
  await ejecutar.click();
  await expect(confirmacion(page)).toBeVisible();
  await expect(page.getByText(/^La conexión pide confirmar desde/)).toBeVisible();
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(confirmacion(page)).toHaveCount(0);
});
