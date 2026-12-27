/**
 * F2b tarea 5: la app armada trae sus herramientas de verdad. La instalación de siempre no carga
 * ninguna de prueba, así que lo que responde es lo que quedó en el armado. Los datos son
 * inventados.
 */

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { resetInstallation } from "./db";
import { FLOWS } from "./env";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { crearLlaveDeAgente } from "./llave-de-agente";

test.beforeEach(async () => {
  await resetInstallation();
});

test("un agente externo ve lo que hay en el espacio", async ({ page }) => {
  await completarPrimerArranque(page);
  const { key } = await crearLlaveDeAgente(FLOWS);
  const client = new Client({ name: "reference-client", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${FLOWS.url}/api/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  try {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("describe_workspace");
    const call = async <Data = unknown>(name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.structuredContent, name).toMatchObject({ ok: true });
      return (result.structuredContent as { data: Data }).data;
    };
    expect(await call("describe_workspace")).toMatchObject({ name: ESPACIO.nombre });
    expect(await call("get_theme")).toHaveProperty("tokens");
    expect(await call("list_connections")).toMatchObject({ connections: [] });
    expect(await call("list_datasets")).toMatchObject({ datasets: [] });
    expect(await call("list_pages")).toMatchObject({ pages: [] });
    expect(await call("get_page_schema")).toHaveProperty("schema");
    const { types } = await call<{ types: { type: string }[] }>("list_widget_types");
    expect(types.length).toBeGreaterThan(0);
    const read = await call<{ example: { widgets: unknown[] } }>("get_widget_type", {
      type: types[0]?.type,
    });
    expect(read.example.widgets).toHaveLength(1);
  } finally {
    await client.close();
  }
});
