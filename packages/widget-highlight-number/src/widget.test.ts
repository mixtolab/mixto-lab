import { readFileSync } from "node:fs";
import type { PageWidget } from "@mixto/core";
import { checkWidgetContract } from "@mixto/widgets";
import { describe, expect, it } from "vitest";
import { widget } from "./index";

const frozen = JSON.parse(
  readFileSync(new URL("../schemas/highlight-number.v1.json", import.meta.url), "utf8"),
);

type Data = NonNullable<PageWidget["data"]>;

const data: Data = {
  dataset: "ventas",
  params: {},
  shape: { measures: [{ name: "clientes", agg: "count_distinct", field: "cliente" }] },
  slots: { value: ["clientes"] },
};

describe("highlight-number", () => {
  it("pasa la suite del contrato de widget", async () => {
    const report = await checkWidgetContract(widget, {
      frozen: { 1: frozen },
      examples: {
        1: {
          basic: { parts: { options: {}, data } },
          complete: {
            parts: {
              options: {
                text: "Clientes que compraron por primera vez esta semana.",
                format: "number",
                decimals: 0,
                abbreviate: "never",
                align: "center",
              },
              data,
            },
          },
        },
      },
    });
    expect(report).toEqual([]);
  });
});
