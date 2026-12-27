import { checkToolContract } from "@mixto/tools";
import { expect, it } from "vitest";
import { discoveryHarness } from "../../agent-door/testing/world";
import { tool } from "./index";

const unknown = (page: string) => ({
  input: { page },
  code: "not_found",
  reason: "unknown_page",
});
const harness = discoveryHarness(({ own, far }) => ({
  good: {
    latest: { input: { page: own.pageId } },
    published: { input: { page: own.pageId, version: "published" } },
    draft: { input: { page: own.draftPageId } },
  },
  bad: {
    unknown: unknown("nada"),
    elsewhere: unknown(far.pageId),
    unpublished: {
      input: { page: own.draftPageId, version: "published" },
      code: "not_found",
      reason: "no_published_version",
    },
  },
}));

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 60_000);
