import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/text.v1.json", import.meta.url), "utf8"),
);

describe("text", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: {
            parts: {
              options: {
                blocks: [{ kind: "paragraph", content: [{ kind: "text", text: "Hola" }] }],
              },
            },
          },
          complete: {
            parts: {
              options: {
                blocks: [
                  { kind: "heading", content: [{ kind: "text", text: "Resumen", bold: true }] },
                  {
                    kind: "paragraph",
                    content: [
                      { kind: "text", text: "Las ventas suman " },
                      { kind: "value", field: { kind: "field", field: "ventas" } },
                      { kind: "text", text: " este mes.", italic: true },
                    ],
                  },
                  {
                    kind: "list",
                    ordered: true,
                    items: [
                      [{ kind: "text", text: "Primero" }],
                      [{ kind: "value", field: { kind: "field", field: "canal" } }],
                    ],
                  },
                ],
              },
              data: {
                dataset: "ventas",
                params: {},
                shape: {
                  groupBy: ["canal"],
                  measures: [{ name: "ventas", agg: "sum", field: "monto" }],
                },
                slots: { values: ["canal", "ventas"] },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
