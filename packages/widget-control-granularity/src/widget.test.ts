import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/control-granularity.v1.json", import.meta.url), "utf8"),
);

describe("control-granularity", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: {
            parts: {
              options: {},
              interactions: [{ on: "change", action: "set_variable", variable: "grano" }],
            },
            variables: { grano: { type: "granularity", label: "Agrupar por", default: "day" } },
          },
          complete: {
            parts: {
              options: { grains: ["day", "week", "month", "quarter", "year"], showLabel: false },
              interactions: [{ on: "change", action: "set_variable", variable: "grano" }],
            },
            variables: { grano: { type: "granularity", label: "Agrupar por", default: null } },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
