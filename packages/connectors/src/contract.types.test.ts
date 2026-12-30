/**
 * What the contract demands at compile time and also does at run time. Each `@ts-expect-error` of
 * this file is a test: if that line stopped failing, `pnpm typecheck` goes red. The checks only
 * `tsc` looks at and that run nothing are in `contract.types.check.ts`.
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
      // @ts-expect-error The manifest declares `catalog` and the session has no `introspect`.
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
    // It is also checked on declaring, for what did not go through the compiler.
    expect(() =>
      // @ts-expect-error `literal` is missing.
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
        // @ts-expect-error `literal` is only for the `inline` style.
        literal,
      }),
    ).toThrow(expect.objectContaining({ code: "validation_failed" }));
  });

  it("un manifiesto con una capacidad, una familia o un campo que el contrato no conoce", () => {
    // @ts-expect-error `teleport` is not a capability.
    const capability: ConnectorManifest = { ...BASE, capabilities: ["teleport"] };
    // @ts-expect-error `grafo` is not a family.
    const family: ConnectorManifest = { ...BASE, family: "grafo" };
    // @ts-expect-error A sql connector declares its dialect.
    const dialect: ConnectorManifest = { ...BASE, dialect: undefined };
    // @ts-expect-error The contract is version 2.
    const contract: ConnectorManifest = { ...BASE, contract: 1 };
    const { stringEscape: _texts, ...withoutTexts } = BASE.dialect;
    // @ts-expect-error A dialect declares how it escapes texts.
    const texts: ConnectorManifest = { ...BASE, dialect: withoutTexts };
    const { statementSeparator: _separator, ...withoutSeparator } = BASE.dialect;
    // @ts-expect-error A dialect declares what separates two statements.
    const separator: ConnectorManifest = { ...BASE, dialect: withoutSeparator };
    expect([texts, separator]).toHaveLength(2);
    expect([capability, family, dialect, contract]).toHaveLength(4);
  });

  it("un parámetro cuyo valor no es de su tipo", () => {
    const good: QueryParam = { name: "p1", type: "decimal", value: "12.50" };
    // @ts-expect-error A decimal travels as text.
    const decimal: QueryParam = { name: "p1", type: "decimal", value: 12.5 };
    // @ts-expect-error A parameter cannot be json.
    const json: QueryParam = { name: "p1", type: "json", value: {} };
    expect([good, decimal, json]).toHaveLength(3);
  });
});
