/**
 * Connecting an agent by following only the screen (ADR 0317), against the built app and over the
 * network: the key is created, what the screen says to paste is what the protocol's reference client
 * is given, the call is seen with its readable name, and revoking leaves the agent out. The tools
 * are the two test ones (`herramientas-de-prueba.ts`) and the data is made up.
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { FLOWS_WITH_TEST_CONNECTORS } from "./env";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, PROPIETARIO } from "./helpers";

test.use({ baseURL: FLOWS_WITH_TEST_CONNECTORS.url });

const SCREEN = `/w/${ESPACIO.direccion}/settings/agents`;
const NAME = "Asistente del recorrido";

test.beforeEach(async () => {
  await resetInstallation(FLOWS_WITH_TEST_CONNECTORS);
});

/** Confirms with the password and creates a key. Returns what the screen says to paste. */
async function createKey(page: Page): Promise<string> {
  await page.getByLabel("Tu contraseña", { exact: true }).fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: "Confirmar que soy yo" }).click();
  await page.getByLabel("Nombre de la clave").fill(NAME);
  await page.getByRole("button", { name: "Crear clave" }).click();
  await expect(page.getByText("no se volverá a mostrar")).toBeVisible();
  return page.getByLabel("Configuración", { exact: true }).inputValue();
}

/** The reference client, with the pasted block and nothing else. */
async function connect(config: string): Promise<Client> {
  const { url, headers } = JSON.parse(config).mcpServers.mixto;
  const client = new Client({ name: "reference-client", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  return client;
}

test("connects an agent with what the screen says, sees its call and revokes it", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(SCREEN);
  // Before confirming who one is there is no form.
  await expect(page.getByRole("button", { name: "Crear clave" })).toHaveCount(0);
  await expect(page.getByTestId("agents-off-warning")).toContainText("no funcionará hasta que");

  const config = await createKey(page);
  const row = page.getByTestId("agent-keys").getByRole("listitem");
  await expect(row).toContainText("sin usar");
  const key = await page.getByLabel("Clave del agente", { exact: true }).inputValue();
  expect(key).toMatch(/^mixto_key_[A-Za-z0-9_-]{43}$/);
  expect(config).toContain(key);
  await expect(page.getByLabel("Valor del encabezado Authorization", { exact: true })).toHaveValue(
    `Bearer ${key}`,
  );
  expect(JSON.parse(config).mcpServers.mixto.url).toBe(
    await page.getByLabel("Dirección", { exact: true }).inputValue(),
  );

  // The block to paste is seen whole, not only its first line.
  const hidden = await page
    .getByLabel("Configuración", { exact: true })
    .evaluate((box) => box.scrollHeight - box.clientHeight);
  expect(hidden).toBeLessThanOrEqual(0);

  // Agents are off: the agent does not get in, and the screen says why.
  await expect(connect(config)).rejects.toThrow();
  await page.reload();
  await expect(page.getByText(`${NAME} · no llegó a ninguna herramienta`)).toBeVisible();
  await expect(page.getByText("Rechazada: los agentes estaban apagados")).toBeVisible();
  await expect(page.getByText("Herramienta que no existe")).toHaveCount(0);

  // After reloading, the key is nowhere: neither on screen nor in what the server sends.
  expect(await page.content()).not.toContain(key.slice(-43));
  expect(await (await page.request.get(SCREEN)).text()).not.toContain(key.slice(-43));
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`termina en ${key.slice(-4)}`);
  await expect(row).toContainText("Armar páginas");

  await page.getByRole("switch", { name: "Dejar entrar a los agentes" }).check();
  await page
    .getByRole("region", { name: "Interruptor y límites" })
    .getByRole("button", { name: "Guardar" })
    .click();
  await expect(page.getByTestId("agents-state")).toContainText("Los agentes pueden entrar");
  await expect(page.getByTestId("agents-off-warning")).toHaveCount(0);

  const client = await connect(config);
  try {
    const answer = await client.callTool({ name: "describe_space", arguments: {} });
    expect(answer.structuredContent).toMatchObject({ ok: true, data: { name: ESPACIO.nombre } });
    await page.reload();
    const call = page.getByTestId("agents-activity").getByRole("listitem");
    await expect(call).toHaveCount(1);
    await expect(call).toContainText("Ver el espacio describe_space");
    await expect(row).toContainText("último uso");

    await page.getByRole("button", { name: `Revocar la clave ${NAME}` }).click();
    await page.getByRole("button", { name: `Sí, revocar la clave ${NAME}` }).click();
    await expect(page.getByText("No hay claves vigentes.")).toBeVisible();
    await page.getByText("Vencidas o revocadas (1)").click();
    await expect(page.getByTestId("agent-keys-ended").getByRole("listitem")).toContainText(
      "Revocada",
    );
    await expect(client.callTool({ name: "describe_space", arguments: {} })).rejects.toThrow();
  } finally {
    await client.close().catch(() => undefined);
  }

  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  for (const change of ["Clave para un agente creada", "Clave de un agente revocada"]) {
    await expect(
      page.getByRole("paragraph").filter({ hasText: new RegExp(`^${change}$`) }),
    ).toHaveCount(1);
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the panel fits the width, with the key on screen and in the list", async ({ page }) => {
    await completarPrimerArranque(page);
    await page.goto(SCREEN);
    await sinDesbordeHorizontal(page, "agentes antes de confirmar");
    await createKey(page);
    await sinDesbordeHorizontal(page, "agentes con la clave a la vista");
    await page.getByRole("button", { name: "Ya la copié, ocultarla" }).click();
    await expect(page.getByLabel("Clave del agente", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Configuración", { exact: true })).toHaveValue(/Bearer TU_CLAVE/);
    await sinDesbordeHorizontal(page, "agentes con una clave en la lista");
  });
});
