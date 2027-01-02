import { describe, expect, it } from "vitest";
import { firstSpace, followedBy, type ListedSpace, nextSpace } from "./data-space";
import type { DocumentObject, EditorDataset, EditorModel } from "./model";

const TREES = { id: "d1", name: "Trees", parameters: [], columns: [] } as EditorDataset;
const PARK = { id: "m1", name: "Park", fields: [], sets: [] } as unknown as EditorModel;
const SOURCES = { datasets: [TREES], models: [PARK] };

/** A page over a model, with a control whose names come from a table. */
const page = (widgets: readonly Record<string, unknown>[]): DocumentObject => ({
  schemaVersion: 9,
  title: "Park",
  datasets: { trees: { id: "d1" } },
  models: { park: { id: "m1" } },
  variables: { species: { type: "text", default: null } },
  widgets,
});
const control = {
  id: "c",
  type: "control-select",
  data: { dataset: "trees" },
  interactions: [{ on: "change", action: "set_variable", variable: "species" }],
};
const chart = { id: "b", type: "bar", modelData: { model: "park" } };
const loose = { id: "t", type: "table", data: { dataset: "trees" } };

describe("the data beside the page", () => {
  it("are those of its first chart, and not those a control takes its names from", () => {
    expect(firstSpace(page([control, chart]), SOURCES)).toBe("m:m1");
    expect(firstSpace(page([control]), SOURCES)).toBeNull();
    expect(firstSpace(page([control, loose, chart]), SOURCES)).toBe("tables");
  });

  it("go back to where they were when a control is left", () => {
    const document = page([control, chart]);
    const chosen = followedBy(document, "c", control, SOURCES);
    expect(chosen).toEqual({ id: "c", space: "tables", control: true });
    let now: ListedSpace = { space: null, back: null };
    now = nextSpace(now, "m:m1", chosen);
    expect(now).toEqual({ space: "tables", back: "m:m1" });
    // From one control to another, it still knows where it came from.
    now = nextSpace(now, "tables", chosen);
    expect(nextSpace(now, "tables", null)).toEqual({ space: "m:m1", back: null });
  });

  it("stay with those of a chart after leaving it", () => {
    const document = page([control, loose, chart]);
    const now = nextSpace(
      { space: "m:m1", back: null },
      "m:m1",
      followedBy(document, "t", loose, SOURCES),
    );
    expect(nextSpace(now, "tables", null)).toEqual({ space: "tables", back: null });
  });
});
