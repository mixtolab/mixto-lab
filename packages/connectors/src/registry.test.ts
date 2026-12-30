import { describe, expect, it } from "vitest";
import { testReport } from "./connector";
import { createConnectorRegistry } from "./registry";
import {
  createMemoryRowsConnector,
  createMemorySqlConnector,
  createSampleSource,
  MEMORY_ROWS_MANIFEST,
  MEMORY_SQL_MANIFEST,
} from "./testing";

describe("registro de conectores", () => {
  it("los conectores de mentira se registran y se piden por su id", () => {
    const sources = [createSampleSource()];
    const registry = createConnectorRegistry();
    registry.register(createMemorySqlConnector(sources));
    registry.register(createMemoryRowsConnector(sources));

    expect(registry.get("memory-sql")?.manifest).toEqual(MEMORY_SQL_MANIFEST);
    expect(registry.require("memory-rows").manifest).toEqual(MEMORY_ROWS_MANIFEST);
  });

  it("lista los manifiestos ordenados por id, sin importar el orden de registro", () => {
    const registry = createConnectorRegistry();
    registry.register(createMemorySqlConnector([]));
    registry.register(createMemoryRowsConnector([]));
    expect(registry.list().map((manifest) => manifest.id)).toEqual(["memory-rows", "memory-sql"]);
  });

  it("la lista es un dato llano: se puede mandar tal cual", () => {
    const registry = createConnectorRegistry();
    registry.register(createMemorySqlConnector([]));
    const list = registry.list();
    expect(JSON.parse(JSON.stringify(list))).toEqual(list);
  });

  it("un registro vacío no tiene nada", () => {
    const registry = createConnectorRegistry();
    expect(registry.list()).toEqual([]);
    expect(registry.get("memory-sql")).toBeUndefined();
  });

  it("no acepta dos conectores con el mismo id", () => {
    const registry = createConnectorRegistry();
    registry.register(createMemorySqlConnector([]));
    expect(() => registry.register(createMemorySqlConnector([]))).toThrow(
      expect.objectContaining({
        code: "conflict",
        details: { reason: "duplicate_connector", connector: "memory-sql" },
      }),
    );
    expect(registry.list()).toHaveLength(1);
  });

  it("pedir un conector que no está instalado es not_found, sin repetir lo pedido", () => {
    const registry = createConnectorRegistry();
    expect(() => registry.require("no-existe")).toThrow(
      expect.objectContaining({
        code: "not_found",
        message: "That connector is not installed",
        details: { reason: "unknown_connector" },
      }),
    );
  });

  it("una clave que todo objeto ya trae no es un conector", () => {
    const registry = createConnectorRegistry();
    expect(registry.get("constructor")).toBeUndefined();
    expect(registry.get("toString")).toBeUndefined();
  });

  it("revisa de nuevo lo que recibe: lo que no cumple no entra", () => {
    const registry = createConnectorRegistry();
    const broken = {
      manifest: { ...MEMORY_SQL_MANIFEST, settingsVersion: 3 },
      test: async () => testReport([]),
      open: async () => ({ close: async () => {} }),
      upgrades: {},
    };
    // This is how a connector that did not go through the compiler arrives.
    expect(() => registry.register(broken as never)).toThrow(
      expect.objectContaining({
        code: "validation_failed",
        details: expect.objectContaining({ reason: "invalid_connector" }),
      }),
    );
    expect(() => registry.register({} as never)).toThrow(
      expect.objectContaining({ code: "validation_failed" }),
    );
    expect(registry.list()).toEqual([]);
  });

  it("el registro no se puede cambiar desde afuera", () => {
    const registry = createConnectorRegistry();
    expect(Object.isFrozen(registry)).toBe(true);
  });
});
