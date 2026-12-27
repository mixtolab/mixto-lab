import { checkToolContract } from "@mixto/tools";
import { mockRegistry } from "@mixto/widgets/testing";
import { expect, it } from "vitest";
import { discoveryHarness } from "../../agent-door/testing/world";
import { tool } from "./index";

const [first] = mockRegistry().list();

const harness = discoveryHarness(() => ({
  good: { first: { input: { type: first?.type } } },
  bad: {
    unknown: { input: { type: "nada" }, code: "not_found", reason: "unknown_widget_type" },
  },
}));

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 60_000);
