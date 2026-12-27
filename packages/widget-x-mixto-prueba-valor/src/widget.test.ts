import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/x-mixto-prueba-valor.v1.json", import.meta.url), "utf8"),
);

describe("x-mixto-prueba-valor", () => {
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
                shape: { groupBy: ["tienda"] },
                slots: { values: ["tienda"] },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
