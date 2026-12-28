import { checkToolContract } from "@mixto/tools";
import { expect, it } from "vitest";
import { discoveryHarness } from "../../agent-door/testing/world";
import { tool } from "./index";

const document = (title: unknown) => ({
  schemaVersion: 3,
  title,
  datasets: {},
  models: {},
  variables: {},
  widgets: [],
});

const harness = discoveryHarness(({ own, far }) => ({
  good: {
    new: { input: { document: document("Cosechas") } },
    version: { input: { document: document("Cosechas"), page: own.pageId } },
    notValid: { input: { document: document(3) } },
  },
  bad: {
    unknown: {
      input: { document: document("x"), page: "nada" },
      code: "not_found",
      reason: "unknown_page",
    },
    elsewhere: {
      input: { document: document("x"), page: far.pageId },
      code: "not_found",
      reason: "unknown_page",
    },
  },
}));

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 60_000);
