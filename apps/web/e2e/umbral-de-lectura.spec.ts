import { resetInstallation } from "./db";
import { FLOWS_QUERY_MAX_ROWS } from "./env";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, cambiarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { openPanel, showQuery, wayTo } from "./table";

/**
 * The read warning threshold of a connection (task 30, ADR 0090), against a real Postgres. A big
 * table (the source's plan calculates several megabytes) and a small one. The threshold is enforced
 * by the engine: with the threshold set, what reaches it is not executed until confirmed, whether
 * asked from the screen or by calling the route directly; without a threshold, or under the
 * threshold, it executes directly; canceling executes nothing; and an editor opened before the
 * threshold was set also stops.
 */
const FUENTE = { nombre: "recorrido_umbral", clave: "clave-inventada-de-umbral-5521" };
const CONEXION = "Fuente con umbral";
// Without a filter: what the plan calculates does not depend on the table having statistics. The
// walkthroughs cut the result at a few rows, and that does not change what the source estimates to
// read.
const GRANDE = "select n, texto from grande";
const CHICA = "select n from chica";

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    grande: "select g as n, repeat('x', 60) as texto from generate_series(1, 60000) as g",
    chica: "select 1 as n",
  });
  // With the statistics in place: the walkthrough does not depend on autovacuum not having run.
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

  // The threshold is set (1 MB) as whoever administers the connection would.
  const puesto = await page.request.patch(`/api/w/${ESPACIO.direccion}/connections/${conexionId}`, {
    data: { queryLimits: { confirmReadMb: 1 } },
  });
  expect(puesto.status()).toBe(200);

  await page.goto(`/w/${ESPACIO.direccion}/datasets/new`);
  await page.getByLabel("Nombre").fill("Con umbral");
  await page.getByRole("button", { name: "Crear y abrir el editor" }).click();
  await page.waitForURL(/\/datasets\/[0-9a-f-]+$/);
  const ejecutar = page.getByRole("button", { name: "Ejecutar", exact: true });

  // What reaches the threshold stops and is shown with its cost: nothing was executed yet.
  await reemplazarConsulta(page, GRANDE);
  await ejecutar.click();
  await expect(confirmacion(page)).toBeVisible();
  await expect(page.getByText(/^Leería unos .*lo estima la fuente/)).toBeVisible();
  await expect(page.getByText(/^La conexión pide confirmar desde/)).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);

  // Canceling executes nothing.
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(confirmacion(page)).toHaveCount(0);

  // Calling the route directly, without going through the screen, does not execute either: the
  // engine responds with what the source estimates and the threshold, and waits for the accepted
  // amount.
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
  // Accepting less than what it reads is not enough.
  const corta = await page.request.post(`/api/w/${ESPACIO.direccion}/queries/run`, {
    data: { ...pedido, confirmRead: { bytesRead: 1024 * 1024 } },
  });
  expect(corta.status()).toBe(409);
  // The same happens through the queue: the long query ends rejected, without executing.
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

  // None of that was executed: the history is still empty.
  const history = await openPanel(page, "history");
  await history.getByRole("button", { name: "Lecturas" }).click();
  await expect(
    page.getByText("Esta tabla todavía no tiene ejecuciones con estos filtros."),
  ).toBeVisible();
  await wayTo(page, "history").click();

  // Confirming executes what was asked.
  await ejecutar.click();
  await expect(confirmacion(page)).toBeVisible();
  await page
    .getByRole("alert")
    .filter({ has: confirmacion(page) })
    .getByRole("button", { name: "Ejecutar", exact: true })
    .click();
  await expect(
    page.getByText(`primeras ${FLOWS_QUERY_MAX_ROWS} filas`, { exact: true }),
  ).toBeVisible();
  await expect(confirmacion(page)).toHaveCount(0);

  // Under the threshold it executes directly, without asking anything.
  await reemplazarConsulta(page, CHICA);
  await ejecutar.click();
  await expect(page.getByText("1 fila", { exact: true })).toBeVisible();
  await expect(confirmacion(page)).toHaveCount(0);

  // Without a threshold, the big one also executes directly.
  const quitado = await page.request.patch(
    `/api/w/${ESPACIO.direccion}/connections/${conexionId}`,
    {
      data: { queryLimits: { confirmReadMb: null } },
    },
  );
  expect(quitado.status()).toBe(200);
  await page.reload();
  await showQuery(page);
  await reemplazarConsulta(page, GRANDE);
  await ejecutar.click();
  await expect(
    page.getByText(`primeras ${FLOWS_QUERY_MAX_ROWS} filas`, { exact: true }),
  ).toBeVisible();
  await expect(confirmacion(page)).toHaveCount(0);

  // The editor was left open without a threshold. Whoever administers the connection sets it now:
  // without reloading anything, the next run also stops, because the threshold that counts is the
  // engine's.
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
