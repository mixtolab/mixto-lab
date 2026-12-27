import { checkToolContract } from "@mixto/tools";
import { mockRegistry } from "@mixto/widgets/testing";
import { expect, it } from "vitest";
import { discoveryHarness, LONG_SEARCH } from "../../agent-door/testing/world";
import { tool } from "./index";

const installed = mockRegistry().list();

const harness = discoveryHarness(() => ({
  good: {
    all: { input: {}, total: installed.length },
    search: { input: { search: installed[0]?.type }, total: 1 },
  },
  bad: LONG_SEARCH,
}));

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 60_000);
