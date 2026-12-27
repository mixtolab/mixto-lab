import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/control-active-filters.v1.json", import.meta.url), "utf8"),
);

describe("control-active-filters", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: {
            parts: {
              options: {},
              interactions: [
                { on: "clear", action: "clear_variables", variables: ["region", "periodo"] },
              ],
            },
            variables: {
              region: { type: "choice", label: "Región", default: null },
              periodo: { type: "date_range", label: "Período", default: null },
            },
          },
          complete: {
            parts: {
              options: { showReset: false, showEmpty: false },
              interactions: [{ on: "clear", action: "clear_variables", variables: ["region"] }],
            },
            variables: { region: { type: "choice", label: "Región", default: "Norte" } },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
