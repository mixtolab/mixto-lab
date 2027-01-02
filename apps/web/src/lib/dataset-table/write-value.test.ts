import { type DatasetColumn, plainColumn } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { exampleOf, writerIn } from "./write-value";

const column = (name: string) => ({ kind: "column" as const, name });
const ENVIRONMENT = { locale: "es-CL", timeZone: "Etc/UTC", currency: "CLP" };
const division: DatasetColumn = {
  ...plainColumn("parte", "decimal"),
  formula: { kind: "call", fn: "divide", args: [column("a"), column("b")] },
};
const rest: DatasetColumn = {
  ...division,
  formula: { kind: "call", fn: "subtract", args: [column("a"), column("b")] },
};
const table = (values: readonly (string | null)[]) => ({
  columns: [{ name: "parte", type: "decimal" as const, calculated: true as const }],
  rows: values.map(() => []),
  own: [(row: number) => values[row]],
});

describe("how the values of a calculated column are written", () => {
  it("those of a division, all with the same decimals, and no longer than they say something", () => {
    const values = ["12.333333333333333333", "7", "0.5"];
    const write = writerIn(table(values), 0, division, ENVIRONMENT);
    const written = values.map(write);
    const decimals = written.map((one) => one.split(",")[1]?.length ?? 0);
    expect(new Set(decimals).size).toBe(1);
    expect(written[0]?.length).toBeLessThan(8);
  });

  it("those of anything else, as they come: nothing of them is left out", () => {
    const write = writerIn(table(["12.3456789", "7"]), 0, rest, ENVIRONMENT);
    expect([write("12.3456789"), write("7")]).toEqual(["12,3456789", "7"]);
  });

  it("the example of it is its first value, or nothing if it has none", () => {
    const shown = [rest];
    expect(exampleOf(table([null, "4.5"]), shown, rest, ENVIRONMENT)).toBe("4,5");
    expect(exampleOf(table([null, null]), shown, rest, ENVIRONMENT)).toBeNull();
    expect(exampleOf(null, shown, rest, ENVIRONMENT)).toBeNull();
  });
});
