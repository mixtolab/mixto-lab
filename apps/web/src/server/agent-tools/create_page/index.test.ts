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

const harness = discoveryHarness(() => ({
  good: {
    plain: { input: { name: "Cosechas del huerto", document: document("Cosechas") } },
    // Same address as the previous one: the tool looks for another.
    again: { input: { name: "Cosechas del huerto", document: document("Cosechas") } },
    withFolder: {
      input: {
        name: "Con carpeta",
        folder: "Huerto",
        document: document("Carpeta"),
        note: "Primera",
      },
    },
  },
  bad: {
    notValid: {
      input: { name: "Rota", document: document(3) },
      code: "validation_failed",
      reason: "invalid_page",
    },
    badSlug: {
      input: { name: "Mala", slug: "Con Espacios", document: document("Mala") },
      code: "validation_failed",
      reason: "invalid_input",
    },
  },
}));

it("cumple el contrato de herramienta", async () => {
  expect(await checkToolContract(tool, harness)).toEqual([]);
}, 60_000);
