import { describe, expect, it } from "vitest";
import { type Chosen, chosenIn, placeQuery } from "./address";
import type { PlaceSource, PlaceTable } from "./place";

const source: PlaceSource = {
  id: "s1",
  name: "Archivo",
  kind: "PostgreSQL",
  family: "sql",
  icon: null,
  installed: true,
  test: null,
};
const table: PlaceTable = {
  id: "t1",
  name: "Libros",
  description: null,
  folder: "Salas & más",
  published: true,
  sources: ["s1"],
  source: null,
  columns: [],
  lost: [],
  saved: false,
  readAt: null,
  state: "ok",
  rows: null,
};
const place = { sources: [source], tables: [table] };
const back = (chosen: Chosen) => chosenIn(new URLSearchParams(placeQuery(chosen)), place);

describe("the address of the place for data", () => {
  it("opens again what was chosen", () => {
    for (const chosen of [
      { search: "", narrowed: null },
      { search: "ventas where", narrowed: { kind: "source", id: "s1" } },
      { search: "", narrowed: { kind: "folder", name: "Salas & más" } },
      { search: "a", narrowed: { kind: "problems" } },
    ] satisfies Chosen[]) {
      expect(back(chosen)).toEqual(chosen);
    }
    expect(placeQuery({ search: "  ", narrowed: null })).toBe("");
  });

  it("does not choose what is not there anymore", () => {
    expect(back({ search: "", narrowed: { kind: "source", id: "gone" } }).narrowed).toBeNull();
    expect(back({ search: "", narrowed: { kind: "folder", name: "gone" } }).narrowed).toBeNull();
  });
});
