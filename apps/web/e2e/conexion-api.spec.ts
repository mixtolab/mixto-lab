import { startSimulatedService } from "@mixto/connector-api/testing";
import { conformanceFixture } from "@mixto/connectors/conformance";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * A connector of the API family is used with the same form and the same routes as a database one:
 * it brings no screen of its own, everything comes from its manifest (F1, task 18). The service is
 * fake, with made-up data, and listens on a port it asks of the system.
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

    // The fields that depend on another appear only when it applies.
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
    // The test service speaks http on this machine.
    await page.getByLabel("Permitir una dirección sin cifrado", { exact: true }).check();

    await page.getByRole("button", { name: "Probar con estos datos" }).click();
    const prueba = page.getByTestId("test-result");
    await expect(prueba).toHaveAttribute("data-ok", "true");
    for (const paso of ["resolve", "connect", "authenticate", "read", "write_check"]) {
      await expect(prueba.locator(`[data-step=${paso}]`)).toHaveAttribute("data-status", "passed");
    }
    // A service does not say whether the credential writes: nothing is asserted.
    await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "unknown");

    await page.getByRole("button", { name: "Crear conexión" }).click();
    await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
    const id = page.url().split("/").pop() ?? "";
    await expect(page.getByRole("heading", { name: "Servicio de pedidos" })).toBeVisible();
    // The key does not come back: the field is empty and says there is one saved.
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

    // What is saved can still be tested, now with the key decrypted by the server.
    await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
    await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");

    // None of this wrote to the service.
    expect(servicio.stats.writes).toBe(0);
    const pedidos = servicio.log.map((pedido) => pedido.method);
    expect(pedidos.every((metodo) => metodo === "GET" || metodo === "OPTIONS")).toBe(true);
    expect(pedidos.length).toBeGreaterThanOrEqual(4);
  } finally {
    await servicio.close();
  }
});
