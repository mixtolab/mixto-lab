/**
 * Condition of task 12 of F2b (ADR 0281), against the built app and over the network: the door is
 * born switched off; it is turned on from Settings → Agents; each call appears in the activity; the
 * daily cap stops and is seen; and switching it off cuts the next call of an already connected
 * agent. The tools are the two test ones (`herramientas-de-prueba.ts`) and the data is made up.
 */

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { resetInstallation } from "./db";
import { FLOWS_WITH_TEST_CONNECTORS } from "./env";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { crearLlaveDeAgente } from "./llave-de-agente";

test.use({ baseURL: FLOWS_WITH_TEST_CONNECTORS.url });

const DOOR = `${FLOWS_WITH_TEST_CONNECTORS.url}/api/mcp`;
const SCREEN = `/w/${ESPACIO.direccion}/settings/agents`;

test.beforeEach(async () => {
  await resetInstallation(FLOWS_WITH_TEST_CONNECTORS);
});

const connect = async (key: string) => {
  const client = new Client({ name: "reference-client", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(DOOR), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  return client;
};

test("la puerta nace apagada, se enciende desde la pantalla, deja su actividad y se corta de nuevo", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const { key } = await crearLlaveDeAgente(FLOWS_WITH_TEST_CONNECTORS, { encender: false });

  // From the factory, not even with a valid key does anyone get in.
  const refused = await page.request.post(DOOR, {
    headers: {
      authorization: `Bearer ${key}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toMatchObject({ error: { details: { reason: "agents_off" } } });

  await page.goto(SCREEN);
  await expect(page.getByRole("heading", { name: "Agentes", level: 2 })).toBeVisible();
  await expect(page.getByTestId("agents-state")).toContainText("Los agentes no pueden entrar");
  await expect(page.getByText("No hay llamadas con esos filtros.")).toBeVisible();

  // It is turned on with a cap of three calls.
  await page.getByRole("switch", { name: "Dejar entrar a los agentes" }).check();
  await page.getByLabel("Llamadas por día de cada autorización").fill("3");
  await page
    .getByRole("region", { name: "Interruptor y límites" })
    .getByRole("button", { name: "Guardar" })
    .click();
  await expect(page.getByText("Guardado")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("agents-state")).toContainText("Los agentes pueden entrar");
  await expect(page.getByLabel("Llamadas por día de cada autorización")).toHaveValue("3");

  // Three calls pass; the fourth does not.
  const client = await connect(key);
  try {
    for (let i = 0; i < 3; i += 1) {
      const result = await client.callTool({ name: "describe_space", arguments: {} });
      expect(result.structuredContent).toMatchObject({ ok: true });
    }
    const fourth = await client.callTool({ name: "describe_space", arguments: {} });
    // An error response arrives as text, not as structured content.
    const [text] = fourth.content as { type: string; text: string }[];
    expect(fourth.isError).toBe(true);
    expect(JSON.parse(text?.text ?? "{}")).toMatchObject({
      ok: false,
      error: { code: "rate_limited", reason: "too_many_calls" },
    });

    await page.reload();
    const activity = page.getByTestId("agents-activity").getByRole("listitem");
    await expect(activity).toHaveCount(3);
    await expect(activity.first()).toContainText("describe_space");
    await expect(activity.first()).toContainText("Salió bien");
    await expect(activity.first()).toContainText("Asistente del recorrido");
    await expect(page.getByText("Tope del día: 1 llamada")).toBeVisible();

    // Switching it off cuts the next call of the same, already connected, agent.
    await page.getByRole("switch", { name: "Dejar entrar a los agentes" }).uncheck();
    await page
      .getByRole("region", { name: "Interruptor y límites" })
      .getByRole("button", { name: "Guardar" })
      .click();
    await expect(page.getByText("Guardado")).toBeVisible();
    await expect(client.callTool({ name: "describe_space", arguments: {} })).rejects.toThrow();
  } finally {
    await client.close().catch(() => undefined);
  }

  // The two changes were left in the audit.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  await expect(
    page.getByRole("paragraph").filter({ hasText: /^Interruptor o tope de los agentes cambiado$/ }),
  ).toHaveCount(2);
});

test.describe("en teléfono", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("la pantalla de agentes cabe en el ancho y deja encender el interruptor", async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    await page.goto(SCREEN);
    await expect(page.getByTestId("agents-state")).toContainText("Los agentes no pueden entrar");
    await page.getByRole("switch", { name: "Dejar entrar a los agentes" }).check();
    await page
      .getByRole("region", { name: "Interruptor y límites" })
      .getByRole("button", { name: "Guardar" })
      .click();
    await expect(page.getByText("Guardado")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
