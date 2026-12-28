import { checkToolContract } from "@mixto/tools";
import { expect, it } from "vitest";
import { discoveryHarness } from "../../agent-door/testing/world";
import { tool } from "./index";

const title = (value: string) => [{ op: "page.set", path: "/title", value }];

const harness = discoveryHarness(({ own, far }) => ({
  good: {
    retitle: { input: { page: own.draftPageId, base: 1, operations: title("Otro título") } },
  },
  bad: {
    stale: {
      input: { page: own.pageId, base: 1, operations: title("x") },
      code: "conflict",
      reason: "stale_page",
    },
    unknownWidget: {
      input: { page: own.pageId, base: 2, operations: [{ op: "widget.remove", id: "no-existe" }] },
      code: "validation_failed",
      reason: "invalid_change",
    },
    unknownPage: {
      input: { page: "nada", base: 1, operations: [] },
      code: "not_found",
      reason: "unknown_page",
    },
    elsewhere: {
      input: { page: far.pageId, base: 1, operations: [] },
      code: "not_found",
      reason: "unknown_page",
    },
  },
}));

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 60_000);
