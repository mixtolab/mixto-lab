import { checkToolContract } from "@mixto/tools";
import { expect, it } from "vitest";
import { discoveryHarness } from "../../agent-door/testing/world";
import { tool } from "./index";

const unknown = (dataset: string) => ({
  input: { dataset },
  code: "not_found",
  reason: "unknown_dataset",
});
const harness = discoveryHarness(({ own, far }) => ({
  good: {
    published: { input: { dataset: own.datasetId } },
    unpublished: { input: { dataset: own.unpublishedDatasetId } },
  },
  bad: { unknown: unknown("nada"), elsewhere: unknown(far.datasetId) },
}));

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 60_000);
