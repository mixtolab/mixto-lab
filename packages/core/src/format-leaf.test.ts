import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifest from "../package.json" with { type: "json" };

describe("format.ts como entrada del navegador (ADR 0166)", () => {
  it("se publica sola, como @mixto/core/format", () => {
    expect(manifest.exports["./format"]).toBe("./src/format.ts");
  });

  it("no importa nada en ejecución: cargarla no trae Zod ni otro módulo", () => {
    const source = readFileSync(new URL("./format.ts", import.meta.url), "utf8");
    const statements = source.match(/^(?:import|export)\b[^;]*?\bfrom\s+"[^"]+";/gm) ?? [];
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.filter((s) => !/^(?:import|export) type\b/.test(s))).toEqual([]);
    expect(source).not.toMatch(/^import\s+"|\bimport\(|\brequire\(/m);
  });
});
