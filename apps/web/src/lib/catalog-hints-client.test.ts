/**
 * Lo que el editor hace con el servidor para completar con el catálogo (tarea 31 de F1): qué pide,
 * qué recuerda y qué hace cuando el servidor se niega. Sin red de verdad: el `fetch` es de mentira.
 */
import { describe, expect, it } from "vitest";
import { catalogHintsUrl, createCatalogLookup, HINTS_MEMORY_MS } from "./catalog-client";
import { completeFromCatalog } from "./sql-autocomplete";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const HINTS = {
  hints: {
    readAt: "2026-11-20T10:00:00.000Z",
    truncated: false,
    tables: [{ path: ["tienda", "pedidos"], kind: "table" }],
    resources: [{ path: ["tienda", "pedidos"], columns: [{ name: "monto", type: "decimal" }] }],
  },
};

function server(respond: (url: string) => Response) {
  const urls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    return respond(url);
  };
  return { urls, fetcher };
}

describe("la dirección", () => {
  it("lleva la búsqueda y las rutas como una lista en JSON", () => {
    const url = catalogHintsUrl("mi espacio", "c-1", {
      q: " ped ",
      tables: [["tienda", "pedidos"]],
    });
    expect(url).toBe(
      "/api/w/mi%20espacio/connections/c-1/catalog/hints?q=ped&tables=%5B%5B%22tienda%22%2C%22pedidos%22%5D%5D",
    );
    expect(catalogHintsUrl("a", "b", {})).toBe("/api/w/a/connections/b/catalog/hints?");
  });
});

describe("lo que pregunta y lo que recuerda", () => {
  it("la misma búsqueda dentro de la memoria no vuelve a la red, y pasado el rato sí", async () => {
    const { urls, fetcher } = server(() => json(HINTS));
    let clock = 1_000;
    const lookup = createCatalogLookup("s", "c", { fetcher, now: () => clock });
    expect(await lookup.tables("ped")).toHaveLength(1);
    expect(await lookup.tables("PED")).toHaveLength(1);
    expect(urls).toHaveLength(1);
    clock += HINTS_MEMORY_MS;
    await lookup.tables("ped");
    expect(urls).toHaveLength(2);
  });

  it("de las columnas pide solo las tablas que no sabe todavía", async () => {
    const { urls, fetcher } = server(() => json(HINTS));
    const lookup = createCatalogLookup("s", "c", { fetcher });
    const first = await lookup.columns([["tienda", "pedidos"]]);
    expect(first.map((c) => c.columns.map((x) => x.name))).toEqual([["monto"]]);
    await lookup.columns([["tienda", "pedidos"]]);
    expect(urls).toHaveLength(1);
  });

  it("una respuesta que no tiene la forma esperada no ofrece nada", async () => {
    const { fetcher } = server(() => json({ hints: { tables: "no" } }));
    const lookup = createCatalogLookup("s", "c", { fetcher });
    expect(await lookup.tables("x")).toEqual([]);
  });

  it("un fallo de red o del servidor no ofrece nada ni deja de intentar", async () => {
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) throw new Error("sin red");
      if (calls === 2) return json({ error: { code: "internal" } }, 500);
      return json(HINTS);
    };
    const lookup = createCatalogLookup("s", "c", { fetcher });
    expect(await lookup.tables("a")).toEqual([]);
    expect(await lookup.tables("b")).toEqual([]);
    expect(await lookup.tables("c")).toHaveLength(1);
  });
});

describe("si el servidor se niega, no se ofrece ningún nombre", () => {
  it.each([403, 404])("con un %s deja de preguntar y no ofrece nada", async (status) => {
    const { urls, fetcher } = server(() => json({ error: { code: "forbidden" } }, status));
    const lookup = createCatalogLookup("s", "c", { fetcher });
    const text = "select * from ";
    expect(await completeFromCatalog(text, text.length, lookup)).toBeNull();
    const withTable = "select p. from tienda.pedidos p";
    expect(await completeFromCatalog(withTable, "select p.".length, lookup)).toBeNull();
    // Después de la primera negativa ni siquiera se vuelve a preguntar.
    expect(urls).toHaveLength(1);
  });

  it("con una respuesta sin foto del catálogo tampoco ofrece nada", async () => {
    const { fetcher } = server(() => json({ hints: null }));
    const lookup = createCatalogLookup("s", "c", { fetcher });
    const text = "select * from ";
    expect(await completeFromCatalog(text, text.length, lookup)).toBeNull();
  });
});
