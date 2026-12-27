import { DATASET_COLUMN_TYPES } from "@mixto/core";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { catalogResourceQuery } from "./catalog-api";
import {
  appendPage,
  catalogListUrl,
  catalogRefreshUrl,
  catalogResourceUrl,
  EXPLORER_PAGE_SIZE,
  pathKey,
  pathLabel,
  readCatalogPage,
  readCatalogResource,
  readCatalogSummary,
} from "./catalog-client";

const summary = {
  connectionId: "c1",
  connectorId: "memory-sql",
  readAt: "2026-11-18T10:00:00.000Z",
  resourceCount: 2,
  truncated: false,
};

describe("direcciones de la API del catálogo", () => {
  it("la lista lleva la búsqueda, el grupo y la página solo si hay", () => {
    expect(catalogListUrl("mi espacio", "c/1", { q: "  ", group: null, offset: 0 })).toBe(
      `/api/w/mi%20espacio/connections/c%2F1/catalog?limit=${EXPLORER_PAGE_SIZE}`,
    );
    const url = new URL(
      catalogListUrl("ws", "c1", { q: " pedidos  de hoy ", group: "tienda & co", offset: 50 }),
      "http://x.test",
    );
    expect(url.searchParams.get("q")).toBe("pedidos  de hoy");
    expect(url.searchParams.get("group")).toBe("tienda & co");
    expect(url.searchParams.get("offset")).toBe("50");
  });

  it("la ruta de un recurso viaja como una lista en JSON que la API entiende", () => {
    const url = new URL(catalogResourceUrl("ws", "c1", ["tienda", 'a"b&c=d']), "http://x.test");
    const parsed = catalogResourceQuery.parse({ path: url.searchParams.get("path") });
    expect(parsed.path).toEqual(["tienda", 'a"b&c=d']);
  });

  it("la API rechaza una ruta que no es una lista de nombres", () => {
    for (const bad of ["tienda", "[]", "[1]", '"x"', "{", `[${'"a",'.repeat(9)}"a"]`]) {
      expect(catalogResourceQuery.safeParse({ path: bad }).success, bad).toBe(false);
    }
  });

  it("la lectura de la fuente va a refresh", () => {
    expect(catalogRefreshUrl("ws", "c1")).toBe("/api/w/ws/connections/c1/catalog/refresh");
  });

  it("la clave y el nombre de una ruta", () => {
    expect(pathKey(["a", "b"])).not.toBe(pathKey(["a.b"]));
    expect(pathLabel(["a", "b"])).toBe("a.b");
  });
});

describe("leer las respuestas", () => {
  const page = {
    ...summary,
    matched: 1,
    total: 1,
    offset: 0,
    limit: 50,
    groups: [{ name: "tienda", count: 1 }],
    resources: [
      {
        path: ["tienda", "pedidos"],
        kind: "table",
        description: null,
        rowCount: 5,
        columnCount: 2,
        matchedColumns: [],
      },
    ],
  };

  it("una página bien formada vuelve con su fecha ya convertida", () => {
    const read = readCatalogPage({ catalog: page });
    expect(read?.readAt).toBeInstanceOf(Date);
    expect(read?.resources[0]?.path).toEqual(["tienda", "pedidos"]);
  });

  it("sin foto es null, y lo que no tiene la forma se descarta", () => {
    expect(readCatalogPage({ catalog: null })).toBeNull();
    expect(readCatalogPage({ catalog: { ...page, resources: [{ path: "x" }] } })).toBeUndefined();
    expect(readCatalogPage(null)).toBeUndefined();
    expect(readCatalogSummary({ catalog: summary })?.resourceCount).toBe(2);
    expect(readCatalogSummary({ catalog: {} })).toBeUndefined();
    expect(readCatalogResource({ resource: { path: ["a"] } })).toBeUndefined();
  });
});

describe("el tipo de una columna", () => {
  const resource = (type: string) => ({
    path: ["tienda", "pedidos"],
    kind: "table",
    description: null,
    rowCount: null,
    columnCount: 1,
    columns: [{ name: "monto", type, sourceType: null, nullable: null }],
  });

  it("es uno de los tipos comunes, y cada uno tiene su nombre en los dos idiomas", () => {
    for (const type of DATASET_COLUMN_TYPES) {
      expect(readCatalogResource({ resource: resource(type) })?.columns[0]?.type).toBe(type);
      for (const messages of [es, en]) {
        const name: unknown = Reflect.get(messages.datasets.grid.types, type);
        expect(typeof name === "string" && name !== "", `${type}`).toBe(true);
      }
    }
  });

  it("un tipo que no es común no se da por bueno: no habría cómo nombrarlo", () => {
    expect(readCatalogResource({ resource: resource("varchar") })).toBeUndefined();
  });
});

describe("juntar páginas", () => {
  it("no repite lo que ya se mostraba", () => {
    const shown = [{ path: ["a", "1"] }, { path: ["a", "2"] }];
    const next = [{ path: ["a", "2"] }, { path: ["a", "3"] }];
    expect(appendPage(shown, next).map((item) => item.path.join("."))).toEqual([
      "a.1",
      "a.2",
      "a.3",
    ]);
  });
});
