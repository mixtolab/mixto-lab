import { checkToolContract } from "@mixto/tools";
import { expect, it } from "vitest";
import { dataHarness, testShapeRunner } from "../../agent-door/testing/data-world";
import { tool } from "./index";

const harness = dataHarness(await testShapeRunner(), ({ own, far }) => {
  const input = { dataset: own.datasetId };
  const unknown = (dataset: string) => ({
    input: { dataset },
    code: "not_found",
    reason: "unknown_dataset",
  });
  return {
    good: {
      all: { input, total: 6 },
      columns: { input: { ...input, columns: ["kilos", "encargado"] }, total: 6 },
      filtered: { input: { dataset: own.filteredId, params: { parcela: "vega-topacio" } } },
    },
    bad: {
      unknown: unknown("nada"),
      elsewhere: unknown(far.datasetId),
      unpublished: {
        input: { dataset: own.unpublishedId },
        code: "not_found",
        reason: "not_published",
      },
      withoutParameter: {
        input: { dataset: own.filteredId },
        code: "validation_failed",
        reason: "invalid_parameters",
      },
      hidden: {
        input: { ...input, columns: ["nota"] },
        code: "validation_failed",
        reason: "unknown_column",
      },
    },
    held: input,
  };
});

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 120_000);
