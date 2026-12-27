/**
 * Condición de la tarea 3 de F2b: el cliente de referencia del protocolo lista las herramientas y
 * llama a una, contra la app construida tal como se despliega, por la red. Las herramientas son las
 * dos de prueba (`herramientas-de-prueba.ts`) y los datos son inventados.
 */

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { revokeAgentGrant } from "../src/server/auth/agent-grants";
import { resetInstallation, withDatabase } from "./db";
import { FLOWS_WITH_TEST_CONNECTORS } from "./env";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { crearLlaveDeAgente } from "./llave-de-agente";

test.use({ baseURL: FLOWS_WITH_TEST_CONNECTORS.url });

const DOOR = `${FLOWS_WITH_TEST_CONNECTORS.url}/api/mcp`;

test.beforeEach(async () => {
  await resetInstallation(FLOWS_WITH_TEST_CONNECTORS);
});

const newKey = () => crearLlaveDeAgente(FLOWS_WITH_TEST_CONNECTORS);

for (const [era, mode] of [
  ["modern", { pin: "2026-07-28" }],
  ["legacy", "legacy"],
] as const) {
  test(`un agente externo lista las herramientas y llama a una (época ${era})`, async ({
    page,
  }) => {
    await completarPrimerArranque(page);
    const { key, revoke } = await newKey();

    const client = new Client(
      { name: "reference-client", version: "1" },
      { versionNegotiation: { mode } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(DOOR), {
        requestInit: { headers: { authorization: `Bearer ${key}` } },
      }),
    );
    try {
      expect(client.getProtocolEra()).toBe(era);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["describe_space", "write_note"]);
      const result = await client.callTool({ name: "describe_space", arguments: {} });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ ok: true, data: { name: ESPACIO.nombre } });
      const written = await client.callTool({ name: "write_note", arguments: { text: "regar" } });
      expect(written.structuredContent).toMatchObject({ ok: true });

      await withDatabase(
        (db) => revokeAgentGrant(db, revoke.actor, revoke),
        FLOWS_WITH_TEST_CONNECTORS,
      );
      await expect(client.callTool({ name: "describe_space", arguments: {} })).rejects.toThrow();
    } finally {
      await client.close();
    }
  });
}

test("la puerta no responde a la sesión del navegador ni a otro sitio", async ({ page }) => {
  await completarPrimerArranque(page);
  const { key } = await newKey();
  const data = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  // `page.request` lleva la cookie de la sesión abierta.
  const withCookie = await page.request.post(DOOR, {
    data,
    headers: { origin: FLOWS_WITH_TEST_CONNECTORS.url },
  });
  expect(withCookie.status()).toBe(401);
  expect(withCookie.headers()["www-authenticate"]).toBe('Bearer realm="mixto"');

  const elsewhere = await page.request.post(DOOR, {
    data,
    headers: { authorization: `Bearer ${key}`, origin: "https://otro.example" },
  });
  expect(elsewhere.status()).toBe(403);
});
