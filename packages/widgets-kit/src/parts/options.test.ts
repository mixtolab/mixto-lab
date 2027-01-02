/** What was chosen of some parts, as it arrives: what cannot be read is what the widget starts with. */
import { expect, it } from "vitest";
import { NEW_COLUMN, PARTS_DEFAULTS, readListOptions, readPartsOptions } from "./options";

it("starts with what the widget starts with, which may not be what the others do", () => {
  const own = {
    ...PARTS_DEFAULTS,
    paint: "many" as const,
    facts: [{ says: "half" as const, name: "", detail: true }],
  };
  expect(readPartsOptions({})).toEqual(PARTS_DEFAULTS);
  for (const broken of [undefined, "up", 7]) {
    expect(readPartsOptions({ facts: broken, paint: broken }, own)).toEqual(own);
  }
  expect(readPartsOptions({ facts: [] }, own).facts).toEqual([]);
  expect(readPartsOptions({ paint: PARTS_DEFAULTS.paint }, own)).toEqual({
    ...own,
    paint: PARTS_DEFAULTS.paint,
  });
});

it("keeps the place of a column that says nothing known, with one that can be read", () => {
  const columns = [{ says: "share", name: " Part " }, { says: "nothing" }, { says: "value" }];
  expect(readListOptions({ columns }).columns).toEqual([
    { says: "share", name: "Part" },
    { says: NEW_COLUMN, name: "" },
    { says: "value", name: "" },
  ]);
});
