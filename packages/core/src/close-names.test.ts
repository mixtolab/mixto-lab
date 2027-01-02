import { expect, it } from "vitest";
import { closestNames, type NameWork } from "./close-names";

it("sugiere los más parecidos primero, sin mirar tildes, mayúsculas ni separadores", () => {
  const names = ["ventas_diarias", "Ventas-Día", "clientes", "bodegas"];
  expect(closestNames("ventasdia", names)).toEqual(["Ventas-Día", "ventas_diarias"]);
  expect(closestNames("cliente", names)).toEqual(["clientes"]);
});

it("no sugiere nada si nada se parece, ni por una letra suelta", () => {
  expect(closestNames("zzz", ["ventas", "clientes"])).toEqual([]);
  expect(closestNames("e", ["ventas", "clientes"])).toEqual([]);
  expect(closestNames(" ", ["ventas"])).toEqual([]);
});

it("no repite y tiene tope", () => {
  const many = Array.from({ length: 50 }, (_, i) => `tabla_${i}`);
  expect(closestNames("tabla", [...many, ...many])).toHaveLength(5);
});

it("cuenta bien los cambios, y el orden sale de esa cuenta", () => {
  // One, two and three changes: change a letter, remove two, add three.
  const names = ["abcdefghixyz", "abcdefg", "abcdefghx"];
  expect(closestNames("abcdefghi", names)).toEqual(["abcdefghx", "abcdefg", "abcdefghixyz"]);
  expect(closestNames("bcdefghij", ["abcdefghi", "zzzdefghij"])).toEqual([
    "abcdefghi",
    "zzzdefghij",
  ]);
  // The first letter is extra and another changed: two.
  expect(closestNames("xabcdezg", ["abcdefg"])).toEqual(["abcdefg"]);
  // Nine changes are too many, however long the name.
  const long = "abcdefghij".repeat(6);
  expect(closestNames(`${"x".repeat(8)}${long.slice(8)}`, [long])).toEqual([long]);
  expect(closestNames(`${"x".repeat(9)}${long.slice(9)}`, [long])).toEqual([]);
});

it("el trabajo de comparar tiene tope, también con miles de nombres largos y parecidos", () => {
  const wanted = `${"x".repeat(92)}abcdefgh`;
  const names = Array.from({ length: 5_000 }, (_, i) => `${"x".repeat(92)}${10_000_000 + i}`);
  const close: NameWork = { steps: 0 };
  expect(closestNames(wanted, names, close)).toHaveLength(5);
  // A band of 17 squares for each of the 100 letters of 2,000 names.
  expect(close.steps).toBeLessThanOrEqual(2_000 * 100 * 17);
  const apart: NameWork = { steps: 0 };
  closestNames("y".repeat(100), names, apart);
  expect(apart.steps).toBeLessThanOrEqual(2_000 * 9 * 17);
});

it("un nombre larguísimo se compara por su comienzo", () => {
  expect(closestNames("a".repeat(1_000_000), ["a".repeat(100)])).toHaveLength(1);
});

it("dos letras cruzadas son un solo error, también en un nombre corto", () => {
  expect(closestNames("RUOND", ["ROUND", "FLOOR"])).toEqual(["ROUND"]);
  expect(closestNames("vetnas", ["ventas", "rentas"])).toEqual(["ventas", "rentas"]);
  // At the start, at the end, and in a row where nothing else came that close.
  expect(closestNames("bacd", ["abcd"])).toEqual(["abcd"]);
  expect(closestNames("abdc", ["abcd"])).toEqual(["abcd"]);
  expect(closestNames("badc", ["abcd"])).toEqual([]);
});
