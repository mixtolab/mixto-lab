import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/tabs.v1.json", import.meta.url), "utf8"),
);

describe("tabs", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: { tabs: [{ id: "resumen", label: "Resumen" }] } } },
          complete: {
            parts: {
              options: {
                tabs: [
                  { id: "resumen", label: "Resumen" },
                  { id: "detalle", label: "Detalle" },
                ],
                sticky: true,
              },
              interactions: [{ on: "change", action: "set_variable", variable: "vista" }],
            },
            variables: { vista: { type: "text", label: "Vista", default: "resumen" } },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
