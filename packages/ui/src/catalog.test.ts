import { describe, expect, it } from "vitest";
import { type CatalogEntry, DATA_STATES, INLINE_DATA_STATES, UI_CATALOG } from "./catalog";
import * as ui from "./index";

const entries: readonly CatalogEntry[] = Object.values(UI_CATALOG);

describe("la lista del catálogo", () => {
  it("todo componente que exporta el paquete está en una entrada, y solo en una", () => {
    // A component is named as such: it starts with upper case and is not a constant.
    const components = Object.keys(ui).filter((name) => /^[A-Z][a-z]/.test(name));
    const listed = entries.flatMap((entry) => entry.exports);
    expect(listed.toSorted()).toEqual(components.toSorted());
  });

  it("trae los seis estados de los datos, y dos acompañan al dato", () => {
    expect([...DATA_STATES]).toEqual([
      "loading",
      "empty",
      "error",
      "truncated",
      "forbidden",
      "stale",
    ]);
    expect(UI_CATALOG.dataState.states).toBe(DATA_STATES);
    expect([...INLINE_DATA_STATES]).toEqual(["truncated", "stale"]);
  });
});
