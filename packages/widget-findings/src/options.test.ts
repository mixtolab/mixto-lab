import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { DEFAULT_OPTIONS, MAX_LIMIT, readOptions } from "./options";

const schema = widget.versions[widget.manifest.version]?.options;

describe("the options of the findings", () => {
  it("the browser reads the same as the schema, with the factory values", () => {
    expect(schema).toBeDefined();
    for (const given of [
      {},
      { look: "sentence", abbreviate: "auto" },
      { limit: 1 },
      { limit: MAX_LIMIT, names: [{ value: "Coast", icon: "waves", accent: "chart2" }] },
    ]) {
      expect(readOptions(given)).toEqual(schema?.parse(given));
    }
    expect(readOptions({})).toEqual(DEFAULT_OPTIONS);
  });

  it("what is not on the list falls to the factory value, and the schema rejects it", () => {
    expect(readOptions({ look: "poem", limit: 2.5, names: "a", abbreviate: 1 })).toEqual(
      DEFAULT_OPTIONS,
    );
    expect(readOptions(null)).toEqual(DEFAULT_OPTIONS);
    for (const bad of [
      { look: "poem" },
      { limit: 0 },
      { limit: MAX_LIMIT + 1 },
      { color: "red" },
    ]) {
      expect(schema?.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
