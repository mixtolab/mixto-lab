import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/control-select.v1.json", import.meta.url), "utf8"),
);

const region = { type: "choice", label: "Región", default: null };
const regions = { type: "list", itemType: "text", label: "Regiones", default: null };
const store = { type: "choice", label: "Tienda", default: null };

describe("control-select", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          // Las opciones salen de los datos y elegir escribe la región.
          basic: {
            parts: {
              options: {},
              data: {
                dataset: "ventas",
                params: {},
                shape: { groupBy: ["region"] },
                slots: { value: ["region"] },
              },
              interactions: [{ on: "change", action: "set_variable", variable: "region" }],
            },
            variables: { region },
          },
          // La cascada: varias regiones, con su texto aparte, y la tienda se limpia al cambiarlas.
          complete: {
            parts: {
              options: { search: "always", showLabel: false, allowAll: false },
              data: {
                dataset: "ventas",
                params: {},
                shape: { groupBy: ["region", "nombre"] },
                slots: { value: ["region"], label: ["nombre"] },
              },
              interactions: [
                { on: "change", action: "set_variable", variable: "regions" },
                { on: "change", action: "clear_variables", variables: ["store"] },
              ],
            },
            variables: { regions, store },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
