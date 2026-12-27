import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/ranking-list.v1.json", import.meta.url), "utf8"),
);

type Data = NonNullable<PageWidget["data"]>;

const sum = (name: string) => ({ name, agg: "sum", field: "venta" }) as const;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: {
    groupBy: ["tienda"],
    measures: [sum("ventas")],
    sort: [{ field: "ventas", direction: "desc" }],
  },
  slots: { label: ["tienda"], value: ["ventas"] },
};

describe("ranking-list", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                limit: 5,
                format: "currency",
                decimals: 0,
                abbreviate: "never",
                showPosition: true,
                showBar: true,
                showChange: true,
                goodWhen: "down",
                accent: "chart3",
              },
              data: {
                ...data,
                shape: { ...data.shape, measures: [sum("ventas"), sum("ventas_antes")] },
                slots: { label: ["tienda"], value: ["ventas"], against: ["ventas_antes"] },
              },
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });

  it("pide una sola medida de valor: con dos, el ejemplo no pasa", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: {
            parts: {
              options: {},
              data: {
                ...data,
                shape: { ...data.shape, measures: [sum("ventas"), sum("tickets")] },
                slots: { label: ["tienda"], value: ["ventas", "tickets"] },
              },
            },
          },
        },
      },
    });
    expect(report.map((problem) => problem.path)).toEqual([
      "/examples/1/basic/parts/data/slots/value",
    ]);
  });
});
