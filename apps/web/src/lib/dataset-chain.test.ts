import { datasetDefinitionDocument, emptyDatasetDefinition } from "@mixto/core";
import { describe, expect, it } from "vitest";
import { tableNameFor } from "./dataset-chain";

const accepted = (name: string) =>
  datasetDefinitionDocument.serialize({
    ...emptyDatasetDefinition(),
    references: [{ name, datasetId: "00000000-0000-4000-8000-000000000000" }],
  });

describe("el nombre de tabla que se propone", () => {
  it("conserva las letras del idioma y siempre sirve para la definición", () => {
    for (const [name, expected] of [
      ["Ventas por Año", "ventas_por_año"],
      ["  Índice (2) ", "índice_2"],
      ["売上 明細", "売上_明細"],
      ["2026", "_2026"],
      ["***", "tabla"],
    ] as const) {
      const found = tableNameFor(name, [], "tabla");
      expect(found).toBe(expected);
      expect(() => accepted(found)).not.toThrow();
    }
  });

  it("no repite, y cabe en lo que la base admite sin partir una letra", () => {
    const long = "ñ".repeat(80);
    const first = tableNameFor(long, [], "tabla");
    const second = tableNameFor(long, [first], "tabla");
    expect(first).toBe("ñ".repeat(31));
    expect(second).toBe(`${"ñ".repeat(30)}_2`);
    expect(() => accepted(second)).not.toThrow();
  });
});
