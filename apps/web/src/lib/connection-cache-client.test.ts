/**
 * La política de caché de la conexión vista desde el navegador (tarea 31 de F1): qué dirección
 * llama, qué manda y cómo vuelve un fallo. El `fetch` es de mentira.
 */
import { describe, expect, it } from "vitest";
import { createConnectionCacheClient } from "./connection-cache-client";

const SETTINGS = {
  own: { kind: "duration", seconds: 600 },
  installation: { kind: "none" },
  effective: { policy: { kind: "duration", seconds: 600 }, source: "connection" },
};

function fake(status: number, body: unknown) {
  const calls: { url: string; method: string | undefined; body: string | undefined }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetcher };
}

describe("la política por defecto de la conexión", () => {
  it("la lee de la ruta de la conexión", async () => {
    const { calls, fetcher } = fake(200, SETTINGS);
    const client = createConnectionCacheClient("mi espacio", "c-1", fetcher);
    const result = await client.settings();
    expect(result).toEqual({ ok: true, value: SETTINGS });
    expect(calls).toEqual([
      { url: "/api/w/mi%20espacio/connections/c-1/cache", method: "GET", body: undefined },
    ]);
  });

  it("la elige con un PUT, y `null` la quita", async () => {
    const { calls, fetcher } = fake(200, SETTINGS);
    const client = createConnectionCacheClient("e", "c", fetcher);
    await client.setPolicy({ kind: "duration", seconds: 600 });
    await client.setPolicy(null);
    expect(calls.map((c) => [c.method, c.body])).toEqual([
      ["PUT", JSON.stringify({ policy: { kind: "duration", seconds: 600 } })],
      ["PUT", JSON.stringify({ policy: null })],
    ]);
  });

  it("un rechazo vuelve como un valor, con su código", async () => {
    const { fetcher } = fake(403, { error: { code: "forbidden", message: "no" } });
    const result = await createConnectionCacheClient("e", "c", fetcher).setPolicy(null);
    expect(result).toMatchObject({ ok: false, status: 403, code: "forbidden" });
  });

  it("una respuesta con otra forma no se da por buena", async () => {
    const { fetcher } = fake(200, { own: "no" });
    const result = await createConnectionCacheClient("e", "c", fetcher).settings();
    expect(result).toMatchObject({ ok: false, code: "unexpected_response" });
  });
});
