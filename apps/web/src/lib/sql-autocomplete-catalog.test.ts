/**
 * Autocomplete with the connection catalog (task 31 of F1): which names are needed at the cursor
 * and how they become options. All pure, without browser or network. The tables are made up.
 */
import { describe, expect, it } from "vitest";
import {
  type CatalogColumnsHint,
  type CatalogLookup,
  type CatalogTableHint,
  catalogCompletions,
  catalogNeedAt,
  completeFromCatalog,
  mergeCompletions,
  refsFor,
  tableRefsIn,
  writeName,
} from "./sql-autocomplete";

const TABLES: CatalogTableHint[] = [
  { path: ["tienda", "pedidos"], kind: "table" },
  { path: ["tienda", "clientes"], kind: "view" },
];
const COLUMNS: CatalogColumnsHint[] = [
  {
    path: ["tienda", "pedidos"],
    columns: [
      { name: "id", type: "integer" },
      { name: "monto", type: "decimal" },
      { name: "Fecha de pago", type: "date" },
    ],
  },
  {
    path: ["tienda", "clientes"],
    columns: [
      { name: "id", type: "integer" },
      { name: "nombre", type: "text" },
    ],
  },
];

/** A catalog source that counts how many questions it receives. */
function lookup(): CatalogLookup & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async tables(query) {
      asked.push(`t:${query}`);
      return TABLES.filter((t) => t.path.join(".").includes(query.toLowerCase()));
    },
    async columns(paths) {
      asked.push(`c:${paths.map((p) => p.join(".")).join(",")}`);
      return COLUMNS.filter((c) => paths.some((p) => p.join(".") === c.path.join(".")));
    },
  };
}

/** The text with the cursor where `|` is. */
const at = (marked: string) => ({ text: marked.replace("|", ""), cursor: marked.indexOf("|") });

describe("las tablas que nombra la consulta", () => {
  it("lee las de FROM y JOIN, con su alias si lo traen", () => {
    expect(
      tableRefsIn(
        "select * from tienda.pedidos as p join tienda.clientes c on c.id = p.id where p.id > 1",
      ),
    ).toEqual([
      { path: ["tienda", "pedidos"], alias: "p" },
      { path: ["tienda", "clientes"], alias: "c" },
    ]);
  });

  it("una palabra de SQL después de la tabla no es su alias", () => {
    expect(tableRefsIn("select 1 from pedidos where id = 1")).toEqual([
      { path: ["pedidos"], alias: null },
    ]);
    expect(tableRefsIn("select 1 from pedidos left join clientes on true")).toEqual([
      { path: ["pedidos"], alias: null },
      { path: ["clientes"], alias: null },
    ]);
  });

  it("lee los nombres entre comillas dobles y no mira comentarios ni textos", () => {
    expect(
      tableRefsIn(`-- from viejo
        select 'from falso' from "tienda"."Pedidos de mayo" /* join otra */ x`),
    ).toEqual([{ path: ["tienda", "Pedidos de mayo"], alias: "x" }]);
  });

  it("un alias o un nombre se resuelve sin importar mayúsculas", () => {
    const refs = tableRefsIn("select 1 from tienda.pedidos P join tienda.clientes");
    expect(refsFor(refs, "p").map((r) => r.path.join("."))).toEqual(["tienda.pedidos"]);
    expect(refsFor(refs, "CLIENTES").map((r) => r.path.join("."))).toEqual(["tienda.clientes"]);
    // A table with an alias is only called by its alias.
    expect(refsFor(refs, "pedidos")).toEqual([]);
    expect(refsFor(refs, "nada")).toEqual([]);
    expect(refsFor(refs, null)).toHaveLength(2);
  });
});

describe("qué hace falta en el cursor", () => {
  it("después de FROM o JOIN se piden tablas, con lo que ya se escribió", () => {
    const a = at("select * from |");
    expect(catalogNeedAt(a.text, a.cursor)).toEqual({
      kind: "tables",
      query: "",
      from: a.cursor,
      to: a.cursor,
    });
    const b = at("select * from tienda.ped|");
    expect(catalogNeedAt(b.text, b.cursor)).toMatchObject({
      kind: "tables",
      query: "tienda.ped",
      from: "select * from ".length,
    });
    const c = at("select * from a left JOIN cli|");
    expect(catalogNeedAt(c.text, c.cursor)).toMatchObject({ kind: "tables", query: "cli" });
  });

  it("después de `alias.` se piden las columnas de esa tabla", () => {
    const a = at("select p.mo| from tienda.pedidos p");
    expect(catalogNeedAt(a.text, a.cursor)).toMatchObject({
      kind: "columns",
      qualifier: "p",
      prefix: "mo",
      from: "select p.".length,
    });
  });

  it("sin alias se piden las columnas de todas las tablas de la consulta", () => {
    const a = at("select mo| from tienda.pedidos");
    expect(catalogNeedAt(a.text, a.cursor)).toMatchObject({
      kind: "columns",
      qualifier: null,
      prefix: "mo",
    });
  });

  it("no pide nada dentro de un texto, un comentario, un parámetro o sin tablas nombradas", () => {
    for (const marked of [
      "select 'from |' from pedidos",
      "select 1 -- from |",
      "select {{par|}} from pedidos",
      "select {{rango.fr|}} from pedidos",
      "select mo| ",
    ]) {
      const a = at(marked);
      expect(catalogNeedAt(a.text, a.cursor), marked).toBeNull();
    }
  });
});

describe("las opciones del catálogo", () => {
  it("las tablas se escriben con su ruta, entre comillas si el nombre no es llano", () => {
    const a = at("select * from |");
    const need = catalogNeedAt(a.text, a.cursor);
    if (need === null) throw new Error("se esperaba una necesidad");
    const found = catalogCompletions(need, {
      tables: [...TABLES, { path: ["tienda", "Pedidos de mayo"], kind: "table" }],
      columns: [],
    });
    expect(found?.options.map((o) => [o.label, o.insert, o.kind, o.detail])).toEqual([
      ["tienda.pedidos", "tienda.pedidos", "table", "table"],
      ["tienda.clientes", "tienda.clientes", "table", "view"],
      ["tienda.Pedidos de mayo", 'tienda."Pedidos de mayo"', "table", "table"],
    ]);
    expect(found).toMatchObject({ from: a.cursor, to: a.cursor });
  });

  it("las columnas son las de la tabla del alias, con su tipo", async () => {
    const a = at("select p.| from tienda.pedidos p join tienda.clientes c on c.id = p.id");
    const found = await completeFromCatalog(a.text, a.cursor, lookup());
    expect(found?.options.map((o) => [o.label, o.insert, o.detail])).toEqual([
      ["Fecha de pago", '"Fecha de pago"', "p · date"],
      ["id", "id", "p · integer"],
      ["monto", "monto", "p · decimal"],
    ]);
  });

  it("sin alias junta las columnas de las tablas nombradas, sin repetir un nombre", async () => {
    const a = at("select i| from tienda.pedidos join tienda.clientes on true");
    const found = await completeFromCatalog(a.text, a.cursor, lookup());
    expect(found?.options.map((o) => o.label)).toEqual(["id"]);
  });

  it("pregunta al catálogo solo por las tablas que hacen falta", async () => {
    const source = lookup();
    const a = at("select c.| from tienda.pedidos p join tienda.clientes c on true");
    await completeFromCatalog(a.text, a.cursor, source);
    expect(source.asked).toEqual(["c:tienda.clientes"]);
  });

  it("si el catálogo no responde o no da nada, no ofrece nada y no falla", async () => {
    const broken: CatalogLookup = {
      tables: async () => {
        throw new Error("red caída");
      },
      columns: async () => {
        throw new Error("red caída");
      },
    };
    const a = at("select * from |");
    expect(await completeFromCatalog(a.text, a.cursor, broken)).toBeNull();
    const b = at("select p.| from tienda.pedidos p");
    expect(await completeFromCatalog(b.text, b.cursor, broken)).toBeNull();
    const empty: CatalogLookup = { tables: async () => [], columns: async () => [] };
    expect(await completeFromCatalog(a.text, a.cursor, empty)).toBeNull();
    expect(await completeFromCatalog(b.text, b.cursor, empty)).toBeNull();
  });

  it("al juntar con las opciones de siempre van primero las del catálogo, sin repetir", () => {
    const own = {
      from: 7,
      to: 9,
      options: [
        { label: "monto", kind: "column" as const, insert: "monto" },
        { label: "MAX", kind: "keyword" as const, insert: "MAX" },
      ],
    };
    const catalog = {
      from: 7,
      to: 9,
      options: [
        { label: "monto", kind: "column" as const, insert: "monto", detail: "p · decimal" },
      ],
    };
    expect(mergeCompletions(own, catalog)?.options.map((o) => o.label)).toEqual(["monto", "MAX"]);
    expect(mergeCompletions(own, null)).toBe(own);
    expect(mergeCompletions(null, catalog)).toBe(catalog);
    // If they start in another place, those of the catalog rule.
    expect(mergeCompletions({ ...own, from: 1 }, catalog)).toBe(catalog);
  });

  it("los nombres llanos no llevan comillas", () => {
    expect(writeName("monto_total")).toBe("monto_total");
    expect(writeName("Mes del año")).toBe('"Mes del año"');
    expect(writeName('con"comilla')).toBe('"con""comilla"');
  });
});
