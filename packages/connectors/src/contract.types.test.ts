/**
 * Lo que el contrato exige al compilar y también hace al ejecutar. Cada `@ts-expect-error` de este
 * archivo es una prueba: si esa línea dejara de fallar, `pnpm typecheck` se pone en rojo. Las
 * comprobaciones que solo mira `tsc` y no ejecutan nada están en `contract.types.check.ts`.
 */
import { describe, expect, it } from "vitest";
import { defineConnector, type QueryParam, type ResultCursor, testReport } from "./connector";
import type { ConnectorManifest } from "./manifest";

const label = { en: "Label", es: "Etiqueta" };

const BASE = {
  contract: 3,
  id: "ejemplo",
  version: "1.0.0",
  name: { en: "Example", es: "Ejemplo" },
  family: "sql",
  settingsVersion: 1,
  config: {
    fields: [
      { key: "host", kind: "text", label, required: true },
      { key: "port", kind: "integer", label, required: false },
    ],
  },
  dialect: {
    name: "ejemplo",
    identifierQuote: "double_quote",
    identifierEscape: "doubled",
    stringEscape: "doubled",
    statementSeparator: "semicolon",
    parameters: { style: "positional" },
    rowLimit: "limit",
  },
  capabilities: [],
  requirements: [],
} as const satisfies ConnectorManifest;

const test = async () => testReport([]);
const close = async () => {};
const execute = async (): Promise<ResultCursor> => {
  throw new Error("sin uso");
};

describe("lo que no compila", () => {
  it("declarar una capacidad y no implementar su método", () => {
    const manifest = { ...BASE, capabilities: ["catalog"] } as const;
    const connector = defineConnector({
      manifest,
      test,
      // @ts-expect-error El manifiesto declara `catalog` y la sesión no tiene `introspect`.
      open: async () => ({ execute, close }),
    });
    expect(connector.manifest.capabilities).toEqual(["catalog"]);
  });

  it("un dialecto sin parámetros que no entrega su función de escape", () => {
    const manifest = {
      ...BASE,
      dialect: { ...BASE.dialect, parameters: { style: "inline" } },
    } as const;
    const open = async () => ({ execute, close });
    // También se revisa al declarar, para lo que no pasó por el compilador.
    expect(() =>
      // @ts-expect-error Falta `literal`.
      defineConnector({ manifest, test, open }),
    ).toThrow(expect.objectContaining({ code: "validation_failed" }));
    const literal = (param: QueryParam) => String(param.value);
    expect(typeof defineConnector({ manifest, test, open, literal }).literal).toBe("function");
  });

  it("entregar una función de escape cuando el dialecto sí tiene parámetros", () => {
    const literal = (param: QueryParam) => String(param.value);
    expect(() =>
      defineConnector({
        manifest: BASE,
        test,
        open: async () => ({ execute, close }),
        // @ts-expect-error `literal` es solo para el estilo `inline`.
        literal,
      }),
    ).toThrow(expect.objectContaining({ code: "validation_failed" }));
  });

  it("un manifiesto con una capacidad, una familia o un campo que el contrato no conoce", () => {
    // @ts-expect-error `teleport` no es una capacidad.
    const capability: ConnectorManifest = { ...BASE, capabilities: ["teleport"] };
    // @ts-expect-error `grafo` no es una familia.
    const family: ConnectorManifest = { ...BASE, family: "grafo" };
    // @ts-expect-error Un conector sql declara su dialecto.
    const dialect: ConnectorManifest = { ...BASE, dialect: undefined };
    // @ts-expect-error El contrato es la versión 2.
    const contract: ConnectorManifest = { ...BASE, contract: 1 };
    const { stringEscape: _texts, ...withoutTexts } = BASE.dialect;
    // @ts-expect-error Un dialecto declara cómo escapa los textos.
    const texts: ConnectorManifest = { ...BASE, dialect: withoutTexts };
    const { statementSeparator: _separator, ...withoutSeparator } = BASE.dialect;
    // @ts-expect-error Un dialecto declara qué separa dos sentencias.
    const separator: ConnectorManifest = { ...BASE, dialect: withoutSeparator };
    expect([texts, separator]).toHaveLength(2);
    expect([capability, family, dialect, contract]).toHaveLength(4);
  });

  it("un parámetro cuyo valor no es de su tipo", () => {
    const good: QueryParam = { name: "p1", type: "decimal", value: "12.50" };
    // @ts-expect-error Un decimal viaja como texto.
    const decimal: QueryParam = { name: "p1", type: "decimal", value: 12.5 };
    // @ts-expect-error Un parámetro no puede ser json.
    const json: QueryParam = { name: "p1", type: "json", value: {} };
    expect([good, decimal, json]).toHaveLength(3);
  });
});
