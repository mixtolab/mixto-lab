import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/control-segmented.v1.json", import.meta.url), "utf8"),
);

describe("control-segmented", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: {
            parts: {
              options: {},
              data: {
                dataset: "ventas",
                params: {},
                shape: { groupBy: ["canal"] },
                slots: { value: ["canal"] },
              },
              interactions: [{ on: "change", action: "set_variable", variable: "canal" }],
            },
            variables: { canal: { type: "choice", label: "Canal", default: null } },
          },
          complete: {
            parts: {
              options: { showLabel: false, allowAll: false },
              interactions: [{ on: "change", action: "set_variable", variable: "propios" }],
            },
            variables: { propios: { type: "boolean", label: "Solo propios", default: false } },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
