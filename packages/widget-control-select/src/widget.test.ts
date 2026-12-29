import { readFileSync } from "node:fs";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozenOf = (version: number): unknown =>
  JSON.parse(
    readFileSync(new URL(`../schemas/control-select.v${version}.json`, import.meta.url), "utf8"),
  );
const frozen = { 1: frozenOf(1), 2: frozenOf(2) };

type Examples = Parameters<typeof checkWidgetContract>[1]["examples"];

const region = { type: "choice", label: "Región", default: null } as const;
const regions = { type: "list", itemType: "text", label: "Regiones", default: null };
const store = { type: "choice", label: "Tienda", default: null };

describe("control-select", () => {
  it("pasa la suite del contrato de widget", async () => {
    // Las opciones salen de los datos y elegir escribe la región.
    const basic: NonNullable<Examples[1]>[string] = {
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
    };
    const examples: NonNullable<Examples[1]> = {
      basic,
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
    };
    const report = await checkWidgetContract(widget, {
      frozen,
      examples: {
        1: examples,
        // La versión 2 suma el texto de «nada elegido».
        2: {
          ...examples,
          worded: {
            ...basic,
            parts: { ...basic.parts, options: { allLabel: "Todos" } },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
