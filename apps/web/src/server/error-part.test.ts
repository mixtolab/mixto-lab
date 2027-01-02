/** Why a widget has no data, as it reaches whoever looks at the page: no reason known is lost. */
import { AppError } from "@mixto/core";
import { DATA_MODEL_ERROR_CODES } from "@mixto/core/data-model";
import { describe, expect, it } from "vitest";
import { errorPart } from "./page-data";

const refused = (reason: string, details: Record<string, unknown> = {}) =>
  errorPart(
    "w",
    new AppError("validation_failed", "The model cannot answer", {
      details: { ...details, reason },
    }),
  );

describe("why a model does not answer", () => {
  it("always reaches the screen: without it, it reads as a failure that trying again may fix", () => {
    const lost = DATA_MODEL_ERROR_CODES.filter((code) => !("cause" in refused(code)));
    expect(lost).toEqual([]);
  });

  it("says what its data come by when the days chosen split one of them", () => {
    const split = { measure: "budget", name: "date", grain: "month" };
    expect(refused("grain_not_available", split)).toMatchObject({
      cause: "period_split",
      period: "month",
    });
    // The same code for a cut finer than the data, or one they do not reach: no period is to blame.
    expect(refused("grain_not_available", { measure: "budget", name: "region" })).toEqual({
      widget: "w",
      status: "error",
      code: "validation_failed",
      cause: "detail_not_available",
    });
  });

  it("keeps what was already said better", () => {
    expect(refused("unknown_name", { name: "warmth" })).toMatchObject({ cause: "missing_field" });
    expect(refused("needs_saved_copy")).toMatchObject({ cause: "needs_saved_copy" });
  });

  it("does not take for its own what nobody foresaw", () => {
    expect(refused("something_else")).not.toHaveProperty("cause");
  });
});
