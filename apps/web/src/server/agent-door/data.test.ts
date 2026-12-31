import { isAppError } from "@mixto/core";
import { cannotShapeInSource, type SourceShapeCause } from "@mixto/query";
import { describe, expect, it } from "vitest";
import { explained } from "./data";

const hintFor = (cause: SourceShapeCause) => {
  const said = explained(cannotShapeInSource(cause));
  return isAppError(said) ? said.details.hint : undefined;
};

describe("what an agent is told when the source cannot do a shape", () => {
  it.each<[SourceShapeCause]>([["order_not_in_source"], ["query_order_not_kept"]])(
    "advises an order by a figure for %s",
    (cause) => {
      expect(hintFor(cause)).toContain("order by a figure");
    },
  );

  it.each<[SourceShapeCause]>([["too_many_groups"], ["measure_not_in_source"]])(
    "does not advise another order for %s",
    (cause) => {
      expect(hintFor(cause)).not.toContain("order by a figure");
    },
  );
});
