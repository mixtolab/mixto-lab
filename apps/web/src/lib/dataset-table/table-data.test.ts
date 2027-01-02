import { plainColumn } from "@mixto/core";
import { describe, expect, it } from "vitest";
import type { EditorDataset, EditorModel } from "@/lib/page-editor/model";
import {
  changedColumns,
  modelOf,
  shownColumns,
  withAddedColumn,
  withColumnsBack,
  withOpenTable,
} from "./table-data";

const source = { name: "stations", connector: "postgres", family: "sql" };
const open = {
  id: "a",
  name: "Readings",
  columns: [plainColumn("day", "date"), plainColumn("rain", "decimal")],
  source,
};
const published: EditorDataset = {
  id: "a",
  name: "Old name",
  source,
  parameters: [],
  columns: [{ name: "rain", type: "decimal", label: null, hidden: true }],
};
const other: EditorDataset = { ...published, id: "b", name: "Stations" };

describe("the open table among the rest", () => {
  it("is there although it is not published yet, first", () => {
    expect(withOpenTable([other], open).map((one) => one.name)).toEqual(["Readings", "Stations"]);
  });

  it("is seen as its draft says, in its place, and what is kept from everyone goes on being kept", () => {
    const [, own] = withOpenTable([other, published], open);
    expect(own?.name).toBe("Readings");
    expect(own?.columns.map((one) => [one.name, one.hidden === true])).toEqual([
      ["day", false],
      ["rain", true],
    ]);
  });

  it("opens the first model that uses it", () => {
    const model = (id: string, datasetId: string) =>
      ({ id, tables: [{ name: "t", datasetId }] }) as unknown as EditorModel;
    expect(modelOf([model("1", "b"), model("2", "a")], "a")?.id).toBe("2");
    expect(modelOf([model("1", "b")], "a")).toBeNull();
  });
});

describe("the columns of the rows that are seen", () => {
  const rain = { ...plainColumn("rain", "decimal"), label: "Rain" };

  it("are those of the result, with what the draft says of each", () => {
    const result = [
      { name: "station", type: "text" as const },
      { name: "rain", type: "decimal" as const },
    ];
    const shown = shownColumns(result, [plainColumn("day", "date"), rain]);
    expect(shown.map((one) => [one.name, one.label])).toEqual([
      ["station", null],
      ["rain", "Rain"],
    ]);
    expect(shownColumns(null, [rain])).toEqual([rain]);
  });

  it("changing one of the draft leaves the others; one that was never saved brings them all", () => {
    const next = { ...rain, label: "Rainfall" };
    expect(changedColumns([plainColumn("day", "date"), rain], [rain], next)).toHaveLength(2);
    expect(changedColumns([], [plainColumn("day", "date"), rain], next)).toEqual([
      plainColumn("day", "date"),
      next,
    ]);
  });
});

describe("the calculated columns of a table", () => {
  const [day, rain] = open.columns;
  const made = {
    ...plainColumn("twice", "decimal"),
    formula: { kind: "column" as const, name: "rain" },
  };
  if (day === undefined || rain === undefined) throw new Error("the table has two columns");

  it("one that did not come with the rows is not among those that are seen", () => {
    const names = (calculated: boolean) =>
      shownColumns(
        [
          { name: "rain", type: "decimal" },
          ...(calculated
            ? [{ name: "twice", type: "decimal" as const, calculated: true as const }]
            : []),
        ],
        [rain, made],
      ).map(({ name }) => name);
    expect(names(true)).toEqual(["rain", "twice"]);
    expect(names(false)).toEqual(["rain"]);
  });

  it("a new one goes last, also when the draft does not know yet what its query brings", () => {
    expect(withAddedColumn([day, rain], [day, rain], made)).toEqual([day, rain, made]);
    expect(withAddedColumn([day], [day, rain], made)).toEqual([day, rain, made]);
  });

  it("those that were taken out go back to their places, and only once", () => {
    const other = { ...made, name: "other" };
    const removed = [[1, made] as const, [3, other] as const];
    expect(withColumnsBack([day, rain], removed)).toEqual([day, made, rain, other]);
    expect(withColumnsBack([day, made, rain], removed)).toEqual([day, made, rain, other]);
  });

  it("are marked as such in the list of the data", () => {
    const [own] = withOpenTable([], { ...open, columns: [rain, made] });
    expect(own?.columns.map((one) => one.calculated === true)).toEqual([false, true]);
  });
});
