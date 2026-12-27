import { checkToolContract } from "@mixto/tools";
import { expect, it } from "vitest";
import { discoveryHarness } from "../../agent-door/testing/world";
import { tool } from "./index";

const harness = discoveryHarness(() => ({ good: { plain: { input: {} } }, bad: {} }));

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 60_000);
