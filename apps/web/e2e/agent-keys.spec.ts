/**
 * Connecting an agent by following only the screen (ADR 0317 and 0318), against the built app and over the
 * network: the key is created, what the screen says to paste is what the protocol's reference client
 * is given, the screen says by itself when it got in, and revoking leaves the agent out. The tools
 * are the two test ones (`herramientas-de-prueba.ts`) and the data is made up.
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { sinDesbordeHorizontal } from "./cuenta";
import { resetInstallation } from "./db";
import { FLOWS_WITH_TEST_CONNECTORS } from "./env";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, PROPIETARIO } from "./helpers";

test.use({ baseURL: FLOWS_WITH_TEST_CONNECTORS.url, viewport: { width: 1440, height: 900 } });

const SCREEN = `/w/${ESPACIO.direccion}/settings/agents`;
const NAME = "Asistente del recorrido";

test.beforeEach(async () => {
  await resetInstallation(FLOWS_WITH_TEST_CONNECTORS);
});

/** Confirms with the password and creates a key. Returns what the screen says to paste. */
async function createKey(page: Page): Promise<string> {
  await page.getByLabel("Tu contraseña", { exact: true }).fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: "Confirmar que soy yo" }).click();
  await page.getByLabel("Nombre", { exact: true }).fill(NAME);
  await page.getByRole("button", { name: "Crear clave" }).click();
  await expect(page.getByText("La clave se ve solo ahora")).toBeVisible();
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

test("connects an agent with what the screen says, sees it get in and revokes it", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(SCREEN);
  const headline = page.getByTestId("agents-headline");
  await expect(headline).toHaveText("Todavía no entra ningún agente");
  // Before confirming who one is there is no form.
  await expect(page.getByRole("button", { name: "Crear clave" })).toHaveCount(0);

  const config = await createKey(page);
  const { url, headers } = JSON.parse(config).mcpServers.mixto;
  const key = headers.Authorization.replace("Bearer ", "");
  expect(key).toMatch(/^mixto_key_[A-Za-z0-9_-]{43}$/);

  // The block to paste is seen whole, not only its first line.
  const hidden = await page
    .getByLabel("Configuración", { exact: true })
    .evaluate((box) => box.scrollHeight - box.clientHeight);
  expect(hidden).toBeLessThanOrEqual(0);

  // Field by field, the same two things.
  await page.getByRole("button", { name: "Campo por campo" }).click();
  await expect(page.getByLabel("Dirección", { exact: true })).toHaveValue(url);
  await expect(page.getByLabel("Valor del encabezado Authorization", { exact: true })).toHaveValue(
    `Bearer ${key}`,
  );

  // Agents are off: the agent does not get in, and the screen says why before anyone tries.
  const arrival = page.getByTestId("agent-arrival");
  await expect(arrival).toContainText("Los agentes están apagados");
  await expect(connect(config)).rejects.toThrow();
  await page.getByRole("switch", { name: "Dejar entrar agentes" }).check();
  await expect(arrival).toHaveText("Esperando su primera llamada");
  await expect(headline).toContainText("Un agente puede entrar");

  const client = await connect(config);
  const agent = page.getByRole("region", { name: NAME, exact: true });
  try {
    const answer = await client.callTool({ name: "describe_space", arguments: {} });
    expect(answer.structuredContent).toMatchObject({ ok: true, data: { name: ESPACIO.nombre } });
    // Without reloading: the panel says it, and the list behind it too.
    await expect(arrival).toHaveText("Entró: Ver el espacio", { timeout: 15_000 });
    await expect(
      page.getByLabel("Valor del encabezado Authorization", { exact: true }),
    ).toHaveValue(/mixto_key_/);
    await page.getByRole("button", { name: "Listo", exact: true }).click();
    await expect(agent.getByTestId("agent-calls").getByRole("listitem")).toHaveCount(1);
    await expect(agent).toContainText("Ver el espacio");
    await expect(agent).toContainText("1 intento con los agentes apagados");
    await expect(agent).toContainText(`termina en ${key.slice(-4)}`);

    // The key is nowhere any more: neither on screen nor in what the server sends.
    expect(await page.content()).not.toContain(key.slice(-43));
    expect(await (await page.request.get(SCREEN)).text()).not.toContain(key.slice(-43));

    await page.getByRole("button", { name: `Revocar la clave ${NAME}` }).click();
    await expect(page.getByText("Deja de entrar de inmediato")).toBeVisible();
    await page.getByRole("button", { name: `Sí, revocar la clave ${NAME}` }).click();
    await expect(page.getByText("No hay claves vigentes.")).toBeVisible();
    await expect(headline).toContainText("Ningún agente puede entrar");
    await expect(
      page.getByTestId("agent-keys-ended").getByRole("link", { name: NAME }),
    ).toContainText("Revocada");
    // What it did is still there.
    await expect(agent).toContainText("fue revocada");
    await expect(agent.getByTestId("agent-calls").getByRole("listitem")).toHaveCount(1);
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
    await page.getByRole("button", { name: "Campo por campo" }).click();
    await sinDesbordeHorizontal(page, "agentes con la clave campo por campo");
    await page.getByRole("button", { name: "Cerrar «Conectar un agente»" }).click();
    await expect(page.getByRole("region", { name: NAME, exact: true })).toContainText(
      "Esta clave nunca se usó.",
    );
    await expect(page.getByText("La clave se ve solo ahora")).toHaveCount(0);
    await sinDesbordeHorizontal(page, "agentes con una clave en la lista");
  });
});
