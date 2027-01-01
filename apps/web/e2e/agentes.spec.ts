/**
 * Condition of task 12 of F2b (ADR 0281), on the screen of ADR 0318, against the built app and over
 * the network: the door is born switched off; it is turned on from Settings → Agents; each call
 * appears in what the agent did; the daily cap stops and is seen; and switching it off cuts the next call of an already connected
 * agent. The tools are the two test ones (`herramientas-de-prueba.ts`) and the data is made up.
 */

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { resetInstallation } from "./db";
import { FLOWS_WITH_TEST_CONNECTORS } from "./env";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { crearLlaveDeAgente } from "./llave-de-agente";

// Wide enough for the detail to have its side.
test.use({ baseURL: FLOWS_WITH_TEST_CONNECTORS.url, viewport: { width: 1440, height: 900 } });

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
  const headline = page.getByTestId("agents-headline");
  await expect(headline).toHaveText("Nadie puede entrar: los agentes están apagados");
  // What it did opens under its line.
  await page.getByRole("link", { name: "Asistente del recorrido", exact: true }).click();
  const agent = page.getByRole("region", { name: "Asistente del recorrido", exact: true });
  await expect(agent).toContainText("1 intento con los agentes apagados");

  // It is turned on, and the cap is changed in its sentence to three calls.
  await page.getByRole("switch", { name: "Dejar entrar agentes" }).check();
  await expect(headline).toHaveText("Un agente puede entrar. En 30 días, ningún borrador");
  await page.getByRole("button", { name: "Llamadas al día de cada agente: 5000. Cambiar" }).click();
  const cap = page.getByRole("textbox", { name: "Llamadas al día de cada agente" });
  // What is not a number is said there, and nothing is saved.
  await cap.fill("muchas");
  await cap.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Del 1 al 1.000.000" })).toBeVisible();
  await cap.fill("3");
  await cap.press("Enter");
  await expect(
    page.getByRole("button", { name: "Llamadas al día de cada agente: 3. Cambiar" }),
  ).toBeFocused();
  await page.reload();
  await expect(headline).toContainText("Un agente puede entrar");
  await expect(
    page.getByRole("button", { name: "Llamadas al día de cada agente: 3. Cambiar" }),
  ).toBeVisible();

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
    const calls = agent.getByTestId("agent-calls").getByRole("listitem");
    await expect(calls).toHaveCount(3);
    await expect(calls.first()).toContainText("Ver el espacio");
    await expect(agent).toContainText("1 llamada frenada: tope del día");
    await expect(agent).toContainText("3 llamadas guardadas");

    // The part of the track shows only those calls, and pressed again, all of them.
    const structure = "Asistente del recorrido, Ver qué hay: 3 llamadas.";
    await page.getByRole("link", { name: `${structure} Ver solo eso` }).click();
    await expect(agent).toContainText("Ver qué hay: 3 llamadas guardadas");
    await expect(page).toHaveURL(/level=structure/);
    await page.getByRole("link", { name: `${structure} Ver todo` }).click();
    await expect(page).not.toHaveURL(/level=/);

    // Switching it off cuts the next call of the same, already connected, agent.
    await page.getByRole("switch", { name: "Dejar entrar agentes" }).uncheck();
    await expect(headline).toContainText("Nadie puede entrar");
    await expect(client.callTool({ name: "describe_space", arguments: {} })).rejects.toThrow();
  } finally {
    await client.close().catch(() => undefined);
  }

  // The three changes were left in the audit: on, the cap and off.
  await page.goto(`/w/${ESPACIO.direccion}/settings/audit`);
  await expect(
    page.getByRole("paragraph").filter({ hasText: /^Interruptor o tope de los agentes cambiado$/ }),
  ).toHaveCount(3);
});

test("the focus comes back to the number even if the page draws late", async ({ page }) => {
  await completarPrimerArranque(page);
  // The sentence with the number is there once there is an agent.
  await crearLlaveDeAgente(FLOWS_WITH_TEST_CONNECTORS);
  await page.goto(SCREEN);
  await page.getByRole("button", { name: "Llamadas al día de cada agente: 5000. Cambiar" }).click();
  // A busy computer: React hears its turn to draw two frames after asking for it.
  await page.evaluate(() => {
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (...given: [unknown]) {
      requestAnimationFrame(() => requestAnimationFrame(() => post.apply(this, given)));
    };
  });
  const cap = page.getByRole("textbox", { name: "Llamadas al día de cada agente" });
  await cap.fill("3");
  await cap.press("Enter");
  await expect(
    page.getByRole("button", { name: "Llamadas al día de cada agente: 3. Cambiar" }),
  ).toBeFocused();
});

test("the analyst has its own tab: its key is saved, is not shown again and is removed (ADR 0318)", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(SCREEN);
  await page
    .getByRole("navigation", { name: "Secciones de ajustes" })
    .getByRole("link", { name: "Analista" })
    .click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}/settings/analyst`);
  const off = page.getByText("Sin una clave guardada, las páginas no muestran el analista.");
  await expect(off).toBeVisible();

  // Made up: saving it calls no provider.
  const secret = "made-up-provider-key";
  await page.getByLabel("Modelo", { exact: true }).selectOption({ index: 1 });
  await page.getByLabel("Clave", { exact: true }).fill(secret);
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByText("Las páginas publicadas muestran el analista.")).toBeVisible();
  await page.goto(`/w/${ESPACIO.direccion}/settings/analyst`);
  await expect(page.getByLabel("Clave", { exact: true })).toHaveValue("");
  expect(await page.content()).not.toContain(secret);

  await page.getByRole("button", { name: "Quitar la clave" }).click();
  await expect(off).toBeVisible();
});

test.describe("en teléfono", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("la pantalla de agentes cabe en el ancho y deja encender el interruptor", async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    await crearLlaveDeAgente(FLOWS_WITH_TEST_CONNECTORS, { encender: false });
    await page.goto(SCREEN);
    await expect(page.getByTestId("agents-headline")).toContainText("Nadie puede entrar");
    await page.getByRole("switch", { name: "Dejar entrar agentes" }).check();
    await expect(page.getByTestId("agents-headline")).toContainText("Un agente puede entrar");
    // What the agent did opens under its row, and closes.
    const agent = page.getByRole("region", { name: "Asistente del recorrido", exact: true });
    await expect(agent).toHaveCount(0);
    await page.getByRole("link", { name: "Asistente del recorrido", exact: true }).click();
    await expect(agent).toContainText("Esta clave nunca se usó.");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await agent.getByRole("link", { name: "Cerrar" }).click();
    await expect(agent).toHaveCount(0);
  });

  test("the analyst tab fits the width", async ({ page }) => {
    await completarPrimerArranque(page);
    await page.goto(`/w/${ESPACIO.direccion}/settings/analyst`);
    await expect(page.getByLabel("Modelo", { exact: true })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
