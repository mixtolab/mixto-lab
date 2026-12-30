import { describe, expect, it } from "vitest";
import { writeValue } from "./evaluate";
import { divide, exactOf } from "./numbers";
import { runningTotal } from "./running";

const number = (value: string) => {
  const exact = exactOf(value);
  if (exact === null) throw new Error(value);
  return exact;
};

describe("la suma corrida", () => {
  it("no pierde ningún decimal, y un vacío no suma", () => {
    const add = runningTotal();
    const cells = [null, "0.1", "0.2", null, "9007199254740993", "-0.30"];
    expect(
      cells.map((one) => writeValue(add(one === null ? null : number(one)), "decimal")),
    ).toEqual([null, "0.1", "0.3", "0.3", "9007199254740993.3", "9007199254740993.00"]);
  });

  it("suma miles de cocientes con divisores distintos sin pasarse del tope de cifras", () => {
    const add = runningTotal();
    const one = number("1");
    let last = add(null);
    for (let n = 1; n <= 5_000; n += 1) last = add(divide(one, number(String(n * (n + 1)))));
    // 1/2 + 1/6 + 1/12 + … up to n is n / (n + 1).
    expect(writeValue(last, "decimal")).toBe("0.999800039992");
    // And it goes back exactly to where it was on subtracting the same.
    for (let n = 1; n <= 5_000; n += 1)
      last = add(divide(number("-1"), number(String(n * (n + 1)))));
    expect(Number(writeValue(last, "decimal"))).toBe(0);
  });

  it("un decimal muy largo sigue exacto", () => {
    const add = runningTotal();
    const tiny = `0.${"0".repeat(249)}1`;
    add(number(tiny));
    expect(writeValue(add(number(tiny)), "decimal")).toBe(`0.${"0".repeat(249)}2`);
  });

  it("los aproximados se suman con compensación, también junto a uno exacto", () => {
    const add = runningTotal();
    add(1e16);
    for (let i = 0; i < 10; i += 1) add(1);
    expect(add(-1e16)).toBe(10);
    expect(add(number("0.5"))).toBe(10.5);
  });

  it("lo que no cabe en un número queda vacío", () => {
    const add = runningTotal();
    add(Number.MAX_VALUE);
    expect(add(Number.MAX_VALUE)).toBeNull();
  });
});
