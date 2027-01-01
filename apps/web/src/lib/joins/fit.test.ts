import { describe, expect, it } from "vitest";
import {
  type ColumnFacts,
  type CountedPair,
  type JoinColumn,
  type JoinSide,
  likelyPairs,
  namesFit,
  offered,
  proposed,
} from "./fit";

const column = (name: string, type: JoinColumn["type"] = "integer"): JoinColumn => ({
  name,
  label: null,
  type,
});
const unique = (count: number, from = 1): ColumnFacts => ({
  filled: count,
  distinct: count,
  range: { from, to: from + count - 1 },
});
const many = (filled: number, distinct: number, from = 1): ColumnFacts => ({
  filled,
  distinct,
  range: { from, to: from + distinct - 1 },
});
const side = (
  id: string,
  name: string,
  columns: readonly [JoinColumn, ColumnFacts][],
): JoinSide => ({
  id,
  name,
  columns: columns.map(([one]) => one),
  facts: new Map(columns.map(([one, facts]) => [one.name, facts])),
});

const readings = side("r", "mediciones", [
  [column("estacion_id"), many(480, 4)],
  [column("humedad"), many(480, 60, 30)],
]);
const stations = side("s", "estaciones", [
  [column("id"), unique(4)],
  [column("nombre", "text"), { filled: 4, distinct: 4 }],
]);
const keepers = side("k", "cuidadores", [[column("id"), unique(4)]]);

const counted = (pair: ReturnType<typeof likelyPairs>[number], matched: number, reviewed = 480) =>
  ({ ...pair, matched, reviewed }) satisfies CountedPair;

describe("namesFit", () => {
  const howWell = (from: string, to: string, ownKey = false) => {
    const [table = "", name = ""] = from.split(".");
    const [other = "", key = ""] = to.split(".");
    return namesFit({ table, column: name }, { table: other, column: key }, ownKey);
  };

  it("una columna que nombra a la otra tabla es la que la busca", () => {
    expect(howWell("mediciones.estacion_id", "estaciones.id")).toBe(2);
    expect(howWell("Orders.customerId", "customers.id")).toBe(2);
    expect(howWell("loans.city_code", "cities.code")).toBe(2);
    expect(howWell("préstamos.Código Región", "regiones.codigo")).toBe(2);
  });

  it("dos columnas que se llaman igual, salvo que cada una sea la de su propia tabla", () => {
    expect(howWell("turnos.sala", "salas_2026.sala")).toBe(2);
    expect(howWell("a.codigo", "b.codigo")).toBe(2);
    expect(howWell("clientes.id", "productos.id", true)).toBe(1);
  });

  it("nada en común no dice nada", () => {
    expect(howWell("mediciones.cantidad", "estaciones.id")).toBe(0);
    // «user» y «used» empiezan igual y no son la misma palabra.
    expect(howWell("log.used", "users.key")).toBe(0);
  });

  it("sirve para otros alfabetos", () => {
    expect(howWell("測定.駅", "駅.駅")).toBe(2);
    expect(howWell("измерения.станция_код", "станции.код")).toBe(2);
  });
});

describe("likelyPairs", () => {
  it("encuentra la que busca sin que se llamen igual", () => {
    const [first, ...rest] = likelyPairs(readings, [stations]);
    expect(first).toMatchObject({
      many: { side: "r", column: "estacion_id" },
      one: { side: "s", column: "id" },
      named: 2,
    });
    // La humedad va de 30 a 89 y los códigos de 1 a 4: no hace falta contarla.
    expect(rest).toEqual([]);
  });

  it("vale en los dos sentidos: al traer la lista, la busca la que ya estaba", () => {
    expect(likelyPairs(stations, [readings])[0]).toMatchObject({
      many: { side: "r", column: "estacion_id" },
      one: { side: "s", column: "id" },
    });
  });

  it("una columna que repite sus valores no puede ser la buscada", () => {
    const twice = side("s", "estaciones", [[column("id"), many(8, 4)]]);
    expect(likelyPairs(readings, [twice])).toEqual([]);
  });

  it("de una tabla que no cabe en una lectura solo se cuentan las que se nombran", () => {
    const blind: JoinSide = { ...readings, facts: null };
    expect(likelyPairs(blind, [stations]).map((one) => one.many.column)).toEqual(["estacion_id"]);
  });

  it("no une por decimales, fechas ni sí o no", () => {
    const loose = side("a", "a", [
      [column("monto", "decimal"), unique(4)],
      [column("dia", "date"), unique(4)],
      [column("activo", "boolean"), unique(2)],
    ]);
    expect(likelyPairs(loose, [{ ...loose, id: "b", name: "b" }])).toEqual([]);
  });

  it("una columna que no se resume para quien pregunta no se ofrece", () => {
    const kept: JoinSide = { ...stations, facts: new Map() };
    expect(likelyPairs(readings, [kept])).toEqual([]);
  });
});

describe("proposed", () => {
  it("con códigos chicos dos tablas calzan igual y decide el nombre", () => {
    const pairs = likelyPairs(readings, [keepers, stations]).map((one) => counted(one, 480));
    expect(offered(pairs)).toHaveLength(2);
    expect(proposed(pairs)?.one.side).toBe("s");
  });

  it("si el nombre tampoco alcanza, no propone ninguna", () => {
    const plain = side("r", "datos", [[column("codigo"), many(480, 4)]]);
    const a = side("a", "zonas", [[column("codigo"), unique(4)]]);
    const b = side("b", "turnos", [[column("codigo"), unique(4)]]);
    const pairs = likelyPairs(plain, [a, b]).map((one) => counted(one, 480));
    expect(offered(pairs)).toHaveLength(2);
    expect(proposed(pairs)).toBeNull();
    // Basta con que una calce más.
    expect(
      proposed(pairs.map((one) => (one.one.side === "b" ? { ...one, matched: 400 } : one)))?.one
        .side,
    ).toBe("a");
  });

  it("una cantidad que cae entre los códigos de otra tabla no se propone", () => {
    const sales = side("v", "ventas", [[column("unidades"), many(480, 4)]]);
    const pairs = likelyPairs(sales, [keepers]).map((one) => counted(one, 480));
    expect(offered(pairs)).toHaveLength(1);
    expect(proposed(pairs)).toBeNull();
  });

  it("códigos largos o palabras dicen bastante aunque no se llamen parecido", () => {
    const sparse: ColumnFacts = { filled: 50, distinct: 50, range: { from: 1000, to: 99_000 } };
    const a = side("a", "a", [[column("ref"), { ...sparse, filled: 480 }]]);
    const b = side("b", "b", [[column("clave"), sparse]]);
    expect(proposed(likelyPairs(a, [b]).map((one) => counted(one, 470)))).not.toBeNull();
  });

  it("con menos de seis de cada diez filas no se ofrece", () => {
    const pairs = likelyPairs(readings, [stations]).map((one) => counted(one, 200));
    expect(offered(pairs)).toEqual([]);
    expect(proposed(likelyPairs(readings, [stations]).map((one) => counted(one, 0, 0)))).toBeNull();
  });

  it("dos tablas que se buscan por columnas distintas no empatan", () => {
    const visits = side("v", "visitas", [
      [column("estacion_id"), many(480, 4)],
      [column("cuidador_id"), many(480, 4)],
    ]);
    const pairs = likelyPairs(visits, [stations, keepers])
      .filter((one) => one.named === 2)
      .map((one) => counted(one, 480));
    expect(pairs).toHaveLength(2);
    expect(proposed(pairs)).not.toBeNull();
  });
});
