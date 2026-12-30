/**
 * Searching and paginating in the snapshot of a catalog (task 7 of F1). The tables and columns are
 * made up.
 */
import type { CatalogResourceEntry, CatalogSnapshot } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  buildCatalogIndex,
  CATALOG_PAGE_DEFAULT,
  CATALOG_PAGE_MAX,
  findResource,
  fold,
  searchCatalog,
} from "./catalog-search";

function resource(
  path: string[],
  columns: string[] = [],
  extra: Partial<CatalogResourceEntry> = {},
): CatalogResourceEntry {
  return {
    path,
    kind: "table",
    description: null,
    rowCount: null,
    columnCount: columns.length,
    columns: columns.map((name) => ({ name, type: "text", sourceType: null, nullable: null })),
    ...extra,
  };
}

function snapshotOf(resources: CatalogResourceEntry[]): CatalogSnapshot {
  return { resources, truncated: false };
}

const SMALL = buildCatalogIndex(
  snapshotOf([
    resource(["ventas", "pedidos"], ["id", "cliente", "monto"]),
    resource(["ventas", "clientes"], ["id", "nombre", "región"], { description: "Quién compra" }),
    resource(["almacén", "existencias"], ["bodega", "unidades"]),
    resource(["almacén", "pedidos_pendientes"], ["id", "bodega"]),
    resource(["resumen"], ["total"], { kind: "view" }),
  ]),
);

const names = (found: ReturnType<typeof searchCatalog>) =>
  found.resources.map((item) => item.path.join("."));

describe("fold", () => {
  it("quita tildes y mayúsculas", () => {
    expect(fold("Región ÁÉÍÓÚ ñu")).toBe("region aeiou nu");
  });
});

describe("buscar en el catálogo", () => {
  it("sin búsqueda lista todo en orden de ruta", () => {
    const found = searchCatalog(SMALL, {});
    expect(names(found)).toEqual([
      "almacén.existencias",
      "almacén.pedidos_pendientes",
      "resumen",
      "ventas.clientes",
      "ventas.pedidos",
    ]);
    expect(found.matched).toBe(5);
    expect(found.total).toBe(5);
  });

  it("calza por el nombre, sin importar tildes ni mayúsculas", () => {
    expect(names(searchCatalog(SMALL, { q: "ALMACEN" }))).toEqual([
      "almacén.existencias",
      "almacén.pedidos_pendientes",
    ]);
    expect(names(searchCatalog(SMALL, { q: "almacén" }))).toHaveLength(2);
  });

  it("el nombre exacto va antes que el que empieza igual, y éste antes que el que lo contiene", () => {
    const index = buildCatalogIndex(
      snapshotOf([
        resource(["a", "mis_pedidos"]),
        resource(["a", "pedidos_viejos"]),
        resource(["a", "pedidos"]),
      ]),
    );
    expect(names(searchCatalog(index, { q: "pedidos" }))).toEqual([
      "a.pedidos",
      "a.pedidos_viejos",
      "a.mis_pedidos",
    ]);
  });

  it("todas las palabras deben calzar, cada una donde pueda", () => {
    expect(names(searchCatalog(SMALL, { q: "ventas pedidos" }))).toEqual(["ventas.pedidos"]);
    expect(names(searchCatalog(SMALL, { q: "pedidos monto" }))).toEqual(["ventas.pedidos"]);
    expect(searchCatalog(SMALL, { q: "pedidos zzz" }).matched).toBe(0);
  });

  it("calza por una columna y dice cuál", () => {
    const found = searchCatalog(SMALL, { q: "region" });
    expect(names(found)).toEqual(["ventas.clientes"]);
    expect(found.resources[0]?.matchedColumns).toEqual(["región"]);
  });

  it("calza por el comentario", () => {
    expect(names(searchCatalog(SMALL, { q: "quien compra" }))).toEqual(["ventas.clientes"]);
  });

  it("los que calzan por el nombre van antes que los que calzan por una columna", () => {
    const index = buildCatalogIndex(
      snapshotOf([resource(["a", "aaa"], ["bodega"]), resource(["a", "zzz_bodega"], ["x"])]),
    );
    expect(names(searchCatalog(index, { q: "bodega" }))).toEqual(["a.zzz_bodega", "a.aaa"]);
  });

  it("no nombra columnas cuando ya calzó por el nombre del recurso", () => {
    const found = searchCatalog(SMALL, { q: "pedidos" });
    for (const item of found.resources) expect(item.matchedColumns).toEqual([]);
  });

  it("una palabra con caracteres de expresión regular se busca tal cual", () => {
    const index = buildCatalogIndex(snapshotOf([resource(["a", "x.y"]), resource(["a", "xzy"])]));
    expect(names(searchCatalog(index, { q: "x.y" }))).toEqual(["a.x.y"]);
    expect(searchCatalog(index, { q: ".*" }).matched).toBe(0);
  });

  it("filtra por grupo y cuenta los grupos de lo que calza con la búsqueda", () => {
    const all = searchCatalog(SMALL, {});
    expect(all.groups).toEqual([
      { name: "almacén", count: 2 },
      { name: "ventas", count: 2 },
    ]);
    const inGroup = searchCatalog(SMALL, { group: "ventas" });
    expect(inGroup.total).toBe(2);
    expect(inGroup.matched).toBe(5);
    // The groups do not shrink by the chosen group: they can be changed without clearing anything.
    expect(inGroup.groups).toEqual(all.groups);
    const searched = searchCatalog(SMALL, { q: "pedidos" });
    expect(searched.groups).toEqual([
      { name: "almacén", count: 1 },
      { name: "ventas", count: 1 },
    ]);
  });

  it("un recurso sin nivel de grupo solo sale sin filtro de grupo", () => {
    expect(names(searchCatalog(SMALL, { group: "ventas" }))).not.toContain("resumen");
    expect(names(searchCatalog(SMALL, {}))).toContain("resumen");
  });
});

describe("paginar", () => {
  const many = buildCatalogIndex(
    snapshotOf(
      Array.from({ length: 1000 }, (_, i) =>
        resource([`esquema_${i % 10}`, `tabla_${String(i).padStart(4, "0")}`], ["id", "valor"]),
      ),
    ),
  );

  it("la primera página es de 50 y dice cuántos hay", () => {
    const found = searchCatalog(many, {});
    expect(found.resources).toHaveLength(CATALOG_PAGE_DEFAULT);
    expect(found.total).toBe(1000);
    expect(found.limit).toBe(50);
    expect(found.groups).toHaveLength(10);
  });

  it("las páginas no se repiten y juntas son todo", () => {
    const seen = new Set<string>();
    for (let offset = 0; offset < 1000; offset += 200) {
      for (const item of searchCatalog(many, { offset, limit: 200 }).resources) {
        seen.add(item.path.join("."));
      }
    }
    expect(seen.size).toBe(1000);
  });

  it("los topes se cumplen aunque pidan otra cosa", () => {
    expect(searchCatalog(many, { limit: 100_000 }).resources).toHaveLength(CATALOG_PAGE_MAX);
    expect(searchCatalog(many, { limit: 0 }).limit).toBe(1);
    expect(searchCatalog(many, { offset: -5 }).offset).toBe(0);
    expect(searchCatalog(many, { offset: 5000 }).resources).toEqual([]);
    expect(searchCatalog(many, { limit: Number.NaN }).limit).toBe(CATALOG_PAGE_DEFAULT);
  });

  it("buscar en mil recursos con columnas es rápido", () => {
    searchCatalog(many, { q: "tabla_05" });
    const started = performance.now();
    for (let i = 0; i < 50; i += 1) searchCatalog(many, { q: `tabla_0${i} valor` });
    // Each search is one pass over a thousand resources: it easily fits in one screen frame.
    expect((performance.now() - started) / 50).toBeLessThan(16);
  });
});

describe("encontrar un recurso", () => {
  it("por su ruta exacta", () => {
    expect(findResource(SMALL, ["ventas", "pedidos"])?.columns).toHaveLength(3);
    expect(findResource(SMALL, ["ventas"])).toBeNull();
    expect(findResource(SMALL, ["Ventas", "pedidos"])).toBeNull();
  });
});
