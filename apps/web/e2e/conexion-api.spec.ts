import { startSimulatedService } from "@mixto/connector-api/testing";
import { conformanceFixture } from "@mixto/connectors/conformance";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * Un conector de la familia API se usa con el mismo formulario y las mismas rutas que uno de
 * base de datos: no trae pantalla propia, todo sale de su manifiesto (F1, tarea 18). El servicio
 * es de mentira, con datos inventados, y escucha en un puerto que pide el sistema.
 */
const API = `/api/w/${ESPACIO.direccion}`;
const LISTA = `/w/${ESPACIO.direccion}/connections`;

test.beforeEach(async () => {
  await resetInstallation();
});

test("un servicio web con JSON se conecta con el formulario que sale de su manifiesto, sin que la clave vuelva a la pantalla", async ({
  page,
}) => {
  const servicio = await startSimulatedService({ tables: conformanceFixture().tables });
  try {
    await completarPrimerArranque(page);
    await page.goto(`${LISTA}/new`);
    await page.getByRole("link", { name: /Servicio web con JSON/ }).click();
    await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();

    // Los campos que dependen de otro aparecen solo cuando corresponde.
    await expect(page.getByLabel("Nombre de la cabecera", { exact: true })).toHaveCount(0);
    await page.getByText("Opciones avanzadas").click();
    await page
      .getByLabel("Cómo identificarse", { exact: true })
      .selectOption({ label: "Clave en una cabecera a elección" });
    await expect(page.getByLabel("Nombre de la cabecera", { exact: true })).toBeVisible();
    await page
      .getByLabel("Cómo identificarse", { exact: true })
      .selectOption({ label: "Ficha de acceso (Bearer)" });
    await expect(page.getByLabel("Nombre de la cabecera", { exact: true })).toHaveCount(0);

    await page.getByLabel("Nombre de la conexión").fill("Servicio de pedidos");
    await page.getByLabel("Dirección del servicio", { exact: true }).fill(servicio.baseUrl);
    await page.getByLabel("Ficha o clave", { exact: true }).fill(servicio.tokens.reader);
    // El servicio de prueba habla http en esta máquina.
    await page.getByLabel("Permitir una dirección sin cifrado", { exact: true }).check();

    await page.getByRole("button", { name: "Probar con estos datos" }).click();
    const prueba = page.getByTestId("test-result");
    await expect(prueba).toHaveAttribute("data-ok", "true");
    for (const paso of ["resolve", "connect", "authenticate", "read", "write_check"]) {
      await expect(prueba.locator(`[data-step=${paso}]`)).toHaveAttribute("data-status", "passed");
    }
    // Un servicio no dice si la credencial escribe: no se afirma nada.
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "unknown");

    await page.getByRole("button", { name: "Crear conexión" }).click();
    await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
    const id = page.url().split("/").pop() ?? "";
    await expect(page.getByRole("heading", { name: "Servicio de pedidos" })).toBeVisible();
    // La clave no vuelve: el campo está vacío y dice que hay una guardada.
    await expect(page.getByLabel("Ficha o clave", { exact: true })).toHaveValue("");
    await expect(
      page.getByText("Hay un valor guardado. Déjalo vacío para conservarlo."),
    ).toBeVisible();
    for (const ruta of [`${API}/connections`, `${API}/connections/${id}`]) {
      const respuesta = await page.request.get(ruta);
      expect(respuesta.status()).toBe(200);
      expect(await respuesta.text()).not.toContain(servicio.tokens.reader);
    }
    expect(await page.content()).not.toContain(servicio.tokens.reader);

    // Lo guardado sigue probándose, ahora con la clave descifrada por el servidor.
    await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
    await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");

    // Nada de esto escribió en el servicio.
    expect(servicio.stats.writes).toBe(0);
    const pedidos = servicio.log.map((pedido) => pedido.method);
    expect(pedidos.every((metodo) => metodo === "GET" || metodo === "OPTIONS")).toBe(true);
    expect(pedidos.length).toBeGreaterThanOrEqual(4);
  } finally {
    await servicio.close();
  }
});
