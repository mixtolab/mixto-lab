/** Un resultado guardado de una consulta larga se lee en cualquiera de sus formas (ADR 0269). */
import { describe, expect, it } from "vitest";
import { readStoredResult } from "./query-jobs";

const response = {
  runId: "r1",
  rows: [[1]],
  truncated: false,
  truncatedBy: null,
  origin: "source",
  ageSeconds: null,
  durationMs: 5,
};
const columns = [{ name: "id", type: "integer" }];
const access = { kind: "dataset", datasetId: "d1", key: null } as const;

describe("el resultado guardado de una consulta larga", () => {
  it("de antes de los datasets guardados: dice que salió de su fuente", () => {
    const today = {
      schemaVersion: 3,
      access,
      response: { ...response, columns, saved: null },
    };
    expect(
      readStoredResult({ schemaVersion: 2, access, response: { ...response, columns } }, "c1"),
    ).toEqual(today);
    expect(
      readStoredResult({ schemaVersion: 1, response: { ...response, columns } }, "c1"),
    ).toEqual({ ...today, access: { kind: "connection", connectionId: "c1" } });
  });

  it("de hoy: conserva de cuándo es la copia, y no acepta una forma que no conoce", () => {
    const saved = { readAt: "2031-06-10T12:00:00.000Z", expectedSeconds: 60, late: true };
    const value = { schemaVersion: 3, access, response: { ...response, columns, saved } };
    expect(readStoredResult(value, "c1")).toEqual(value);
    expect(() => readStoredResult({ ...value, schemaVersion: 4 }, "c1")).toThrow();
  });
});
