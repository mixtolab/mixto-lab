import { expect, it } from "vitest";
import { closestNames, type NameWork } from "./names";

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
  // Uno, dos y tres cambios: cambiar una letra, quitar dos, poner tres.
  const names = ["abcdefghixyz", "abcdefg", "abcdefghx"];
  expect(closestNames("abcdefghi", names)).toEqual(["abcdefghx", "abcdefg", "abcdefghixyz"]);
  expect(closestNames("bcdefghij", ["abcdefghi", "zzzdefghij"])).toEqual([
    "abcdefghi",
    "zzzdefghij",
  ]);
  // Sobra la primera letra y otra cambió: dos.
  expect(closestNames("xabcdezg", ["abcdefg"])).toEqual(["abcdefg"]);
  // Nueve cambios son demasiados, por largo que sea el nombre.
  const long = "abcdefghij".repeat(6);
  expect(closestNames(`${"x".repeat(8)}${long.slice(8)}`, [long])).toEqual([long]);
  expect(closestNames(`${"x".repeat(9)}${long.slice(9)}`, [long])).toEqual([]);
});

it("el trabajo de comparar tiene tope, también con miles de nombres largos y parecidos", () => {
  const wanted = `${"x".repeat(92)}abcdefgh`;
  const names = Array.from({ length: 5_000 }, (_, i) => `${"x".repeat(92)}${10_000_000 + i}`);
  const close: NameWork = { steps: 0 };
  expect(closestNames(wanted, names, close)).toHaveLength(5);
  // Una franja de 17 casillas por cada una de las 100 letras de 2.000 nombres.
  expect(close.steps).toBeLessThanOrEqual(2_000 * 100 * 17);
  const apart: NameWork = { steps: 0 };
  closestNames("y".repeat(100), names, apart);
  expect(apart.steps).toBeLessThanOrEqual(2_000 * 9 * 17);
});

it("un nombre larguísimo se compara por su comienzo", () => {
  expect(closestNames("a".repeat(1_000_000), ["a".repeat(100)])).toHaveLength(1);
});
