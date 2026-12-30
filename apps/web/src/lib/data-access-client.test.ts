import { describe, expect, it } from "vitest";
import type { DatasetAccessDto } from "./data-access-api";
import { createDataAccessClient } from "./data-access-client";

interface Call {
  url: string;
  method: string;
  body: unknown;
}

/** A fake `fetch`: it notes what was asked and answers what it was told. */
function fakeFetch(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return { impl, calls };
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

const sheet: DatasetAccessDto = {
  revision: "huella-1",
  columns: [{ column: "documento", class: "sensitive" }],
  rowPolicies: 0,
  published: { number: 2, columns: [{ name: "documento", type: "text", label: null }] },
  connection: {
    id: "c1",
    name: "Tienda",
    governed: true,
    open: { total: 1, datasets: [{ id: "d2", name: "Resumen" }], next: "sigue" },
  },
  viewer: { seesSensitive: false },
};

describe("cliente del acceso a datos de un dataset", () => {
  it("lee la ficha y valida lo que vuelve", async () => {
    const { impl, calls } = fakeFetch(() => json(sheet));
    const client = createDataAccessClient("huerto norte", impl);
    expect(await client.sheet("d 1")).toEqual({ ok: true, value: sheet });
    expect(calls).toEqual([
      { url: "/api/w/huerto%20norte/datasets/d%201/access", method: "GET", body: undefined },
    ]);
  });

  it("una ficha con un campo de más no pasa por buena", async () => {
    const { impl } = fakeFetch(() => json({ ...sheet, rows: [] }));
    const result = await createDataAccessClient("huerto", impl).sheet("d1");
    expect(result).toMatchObject({ ok: false, code: "unexpected_response" });
  });

  it("cambia las clases con PATCH, con la huella que vio", async () => {
    const { impl, calls } = fakeFetch(() => json({ ...sheet, revision: "huella-2" }));
    const client = createDataAccessClient("huerto", impl);
    const input = {
      expectedRevision: "huella-1",
      columns: [{ column: "documento", class: "hidden" as const }],
    };
    const result = await client.setColumnClasses("d1", input);
    expect(result).toMatchObject({ ok: true, value: { revision: "huella-2" } });
    expect(calls).toEqual([
      { url: "/api/w/huerto/datasets/d1/access", method: "PATCH", body: input },
    ]);
  });

  it("dice el motivo cuando otra persona cambió la política entre medio", async () => {
    const { impl } = fakeFetch(() =>
      json({ error: { code: "conflict", details: { reason: "stale_access" } } }, 409),
    );
    const result = await createDataAccessClient("huerto", impl).setColumnClasses("d1", {
      expectedRevision: "huella-vieja",
      columns: [],
    });
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      code: "conflict",
      reason: "stale_access",
    });
  });

  it("pide la página que sigue con el cursor tal cual, sin romper la dirección", async () => {
    const page = { total: 3, datasets: [{ id: "d3", name: "Otro" }], next: null };
    const { impl, calls } = fakeFetch(() => json(page));
    const result = await createDataAccessClient("huerto", impl).moreOpenDatasets("d1", "a+b/c=");
    expect(result).toEqual({ ok: true, value: page });
    expect(calls[0]?.url).toBe("/api/w/huerto/datasets/d1/access/open?after=a%2Bb%2Fc%3D");
  });
});
