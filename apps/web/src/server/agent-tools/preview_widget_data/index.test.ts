import { checkToolContract } from "@mixto/tools";
import { expect, it } from "vitest";
import { dataHarness, pageWith, testShapeRunner } from "../../agent-door/testing/data-world";
import { tool } from "./index";

const TOTAL = [{ name: "total", agg: "sum", field: "kilos" }];
const BY_PLOT = {
  shape: { groupBy: ["parcela"], measures: TOTAL, sort: [{ field: "total", direction: "desc" }] },
  slots: { rows: ["parcela"], values: ["total"] },
};
const PLAIN = { slots: { rows: ["parcela", "encargado"] } };

const harness = dataHarness(await testShapeRunner(), ({ own, far }) => {
  const grouped = pageWith(own.datasetId, BY_PLOT);
  const unknown = (dataset: string) => ({
    input: pageWith(dataset, BY_PLOT),
    code: "not_found",
    reason: "unknown_dataset",
  });
  return {
    good: {
      rows: { input: pageWith(own.datasetId, PLAIN), total: 6 },
      grouped: { input: grouped, total: 3 },
      variable: {
        input: {
          ...pageWith(
            own.datasetId,
            {
              ...BY_PLOT,
              shape: {
                ...BY_PLOT.shape,
                filters: [
                  { field: "parcela", op: "eq", value: { kind: "variable", name: "lugar" } },
                ],
              },
            },
            { lugar: { type: "text", default: null } },
          ),
          variables: { lugar: "vega-topacio" },
        },
        total: 1,
      },
    },
    bad: {
      elsewhere: unknown(far.datasetId),
      notAPage: {
        input: { page: { title: "Sin nada" }, widget: "w1" },
        code: "validation_failed",
        reason: "invalid_page",
      },
      widget: {
        input: { ...grouped, widget: "otro" },
        code: "not_found",
        reason: "unknown_widget",
      },
      result: {
        input: { ...grouped, result: "totals" },
        code: "not_found",
        reason: "unknown_result",
      },
      variable: {
        input: { ...grouped, variables: { lugar: "x" } },
        code: "validation_failed",
        reason: "unknown_variable",
      },
      hidden: {
        input: pageWith(own.datasetId, { slots: { rows: ["nota"] } }),
        code: "validation_failed",
        reason: "shape_not_applicable",
      },
    },
    held: grouped,
  };
});

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 120_000);
