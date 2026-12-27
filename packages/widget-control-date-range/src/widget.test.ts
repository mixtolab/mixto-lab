import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/control-date-range.v1.json", import.meta.url), "utf8"),
);

describe("control-date-range", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: {
            parts: {
              options: {},
              interactions: [{ on: "change", action: "set_variable", variable: "periodo" }],
            },
            variables: { periodo: { type: "date_range", label: "Período", default: null } },
          },
          complete: {
            parts: {
              options: {
                shortcuts: ["yesterday", "lastWeek", "last90"],
                custom: false,
                showLabel: false,
              },
              interactions: [{ on: "change", action: "set_variable", variable: "periodo" }],
            },
            variables: {
              periodo: {
                type: "date_range",
                label: "Período",
                default: { kind: "relative", preset: "this_month", days: null, previous: false },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
