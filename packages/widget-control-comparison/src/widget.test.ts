import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/control-comparison.v1.json", import.meta.url), "utf8"),
);

describe("control-comparison", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: {
            parts: {
              options: {},
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: { contra: { type: "comparison", label: "Comparar con", default: null } },
          },
          complete: {
            parts: {
              options: { choices: ["none", "previous_year"], showLabel: false },
              interactions: [{ on: "change", action: "set_variable", variable: "contra" }],
            },
            variables: {
              contra: {
                type: "comparison",
                label: "Comparar con",
                default: { kind: "previous_year" },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
