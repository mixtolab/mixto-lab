import { describe, expect, it } from "vitest";
import { tableTitle } from "./api";
import { type BringStart, bringHref, bringStart } from "./client";

const queryOf = (href: string): Record<string, string | string[]> => {
  const query = new URL(href, "https://lab.test").searchParams;
  return Object.fromEntries(
    [...new Set(query.keys())].map((key) => {
      const all = query.getAll(key);
      return [key, all.length === 1 ? (all[0] ?? "") : all];
    }),
  );
};

describe("the address of what is brought", () => {
  it.each<BringStart>([
    { connectionId: "c1", path: ["plants"] },
    // A name of a source can have anything in it.
    { connectionId: "c1", path: ["my schema", "años & días", "a.b"] },
    { connectionId: "c1" },
    { datasetId: "d1" },
  ])("says %j and is understood on coming back", (start) => {
    const href = bringHref("lab", start, "m1");
    expect(href).toMatch(/^\/w\/lab\/data\/bring\?/);
    expect(queryOf(href)).toHaveProperty("model", "m1");
    expect(bringStart(queryOf(href))).toEqual(start);
  });

  it("without anything, or with something else, nothing is chosen", () => {
    expect(bringHref("lab")).toBe("/w/lab/data/bring");
    expect(bringStart({})).toBeNull();
    expect(bringStart({ table: "plants", dataset: ["a", "b"] })).toBeNull();
  });
});

describe("what a table is called at first", () => {
  it.each([
    ["stations", "Stations"],
    ["rain_by_day", "Rain by day"],
    ["VENTAS_2026", "VENTAS 2026"],
    ["estaciones__norte ", "Estaciones norte"],
    ["測定", "測定"],
    ["___", "___"],
  ])("%s is %s", (name, title) => {
    expect(tableTitle(name)).toBe(title);
  });
});
