import { checkToolContract } from "@mixto/tools";
import { expect, it } from "vitest";
import { discoveryHarness, LONG_SEARCH } from "../../agent-door/testing/world";
import { tool } from "./index";

const harness = discoveryHarness(() => ({
  good: { all: { input: {}, total: 2 }, search: { input: { search: "SIN PUBLICAR" }, total: 1 } },
  bad: LONG_SEARCH,
}));

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 60_000);
