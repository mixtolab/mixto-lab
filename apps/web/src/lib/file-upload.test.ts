import { describe, expect, it } from "vitest";
import { parseLoadEvent } from "./file-api";
import { fileProblemOf, loadProblemOf } from "./file-upload";

const error = (code: string, details: Record<string, unknown> = {}) => ({
  error: { code, message: "x", details },
});

describe("el avance de una carga", () => {
  it("lee cada línea de la respuesta, y descarta lo que no entiende", () => {
    expect(
      parseLoadEvent('{"type":"progress","phase":"loading","bytes":10,"total":100,"rows":5}'),
    ).toEqual({ type: "progress", phase: "loading", bytes: 10, total: 100, rows: 5 });
    expect(parseLoadEvent('{"type":"done","table":{"table":"ventas"}}')).toEqual({
      type: "done",
      table: { table: "ventas" },
    });
    expect(
      parseLoadEvent(
        '{"type":"error","error":{"code":"source_error","message":"m"},"source":{"errorClass":"configuration","message":"m","sourceMessage":"row 3"}}',
      ),
    ).toEqual({
      type: "error",
      error: { code: "source_error", message: "m" },
      source: { errorClass: "configuration", message: "m", sourceMessage: "row 3" },
    });
    for (const bad of [
      "",
      "no es json",
      "[]",
      '{"type":"progress","phase":"otra","bytes":1,"total":1,"rows":1}',
      '{"type":"progress","phase":"loading","bytes":"1","total":1,"rows":1}',
      '{"type":"error","error":{}}',
      '{"type":"otra"}',
    ]) {
      expect(parseLoadEvent(bad), bad).toBeNull();
    }
  });
});

describe("los problemas de archivos", () => {
  it("cada motivo de la API tiene su texto, con sus datos", () => {
    const size = (bytes: number) => `${bytes} B`;
    expect(
      fileProblemOf(error("validation_failed", { reason: "file_too_large", maxBytes: 2048 }), {
        formatSize: size,
      }),
    ).toEqual({ key: "file_too_large", values: { size: "2048 B" } });
    expect(
      fileProblemOf(
        error("validation_failed", { reason: "unsupported_extension", extensions: ["csv", "tsv"] }),
      ),
    ).toEqual({ key: "unsupported_extension", values: { extensions: ".csv, .tsv" } });
    expect(fileProblemOf(error("validation_failed", { reason: "parts_missing" })).key).toBe(
      "parts_missing",
    );
    expect(fileProblemOf(error("validation_failed", { reason: "not_text" }))).toEqual({
      key: "not_text",
      values: {},
    });
    expect(fileProblemOf(error("validation_failed", { reason: "invalid_columns" })).key).toBe(
      "invalid_columns",
    );
    expect(
      fileProblemOf(error("validation_failed", { problems: [{ field: "table", problem: "x" }] }))
        .key,
    ).toBe("invalid_table_name");
    expect(
      fileProblemOf(error("validation_failed", { problems: [{ field: "name", problem: "x" }] }))
        .key,
    ).toBe("invalid_file_name");
    expect(
      fileProblemOf(
        error("validation_failed", { problems: [{ field: "table", problem: "reserved_name" }] }),
      ).key,
    ).toBe("reserved_table_name");
    // It administers the connection, but does not see all rows: it is not that it lacks that
    // permission.
    expect(fileProblemOf(error("forbidden", { reason: "data_access_restricted" })).key).toBe(
      "data_access_restricted",
    );
    expect(fileProblemOf(error("forbidden")).key).toBe("forbidden");
    for (const reason of ["table_taken", "loading", "upload_incomplete"]) {
      expect(fileProblemOf(error("conflict", { reason })).key).toBe(reason);
    }
    // The name already belongs to a loaded table: the problem says which, to offer replacing it.
    expect(
      fileProblemOf(error("conflict", { reason: "table_exists", tableId: "tabla-1" })),
    ).toEqual({ key: "table_exists", values: {}, tableId: "tabla-1" });
    expect(fileProblemOf(error("conflict", { reason: "table_exists" }))).toEqual({
      key: "table_exists",
      values: {},
    });
    expect(fileProblemOf(error("forbidden")).key).toBe("forbidden");
    expect(fileProblemOf(error("not_found")).key).toBe("notFound");
    expect(fileProblemOf(error("unauthenticated")).key).toBe("unauthenticated");
  });

  it("lo que no se reconoce sale como un error genérico, nunca como un texto de la API", () => {
    for (const body of [null, "x", {}, { error: {} }, error("internal"), error("otra_cosa")]) {
      expect(fileProblemOf(body)).toEqual({ key: "unexpected", values: {} });
    }
  });

  it("la vista previa que no lee el archivo dice dónde, con lo que mandó el conector", () => {
    const body = {
      ...error("source_error", { errorClass: "configuration" }),
      source: { errorClass: "configuration", message: "m", sourceMessage: "line 2, column 9" },
    };
    expect(fileProblemOf(body)).toEqual({
      key: "source.configuration",
      values: {},
      detail: "line 2, column 9",
    });
    expect(fileProblemOf(error("source_error", { errorClass: "configuration" }))).toEqual({
      key: "source.configuration",
      values: {},
    });
  });

  it("un error de la fuente sale por su clase, con el detalle y con el tope de filas", () => {
    expect(
      loadProblemOf(
        {
          type: "error",
          error: { code: "source_error", message: "m" },
          source: { errorClass: "configuration", message: "m", sourceMessage: "row 3, column" },
        },
        {},
      ),
    ).toEqual({ key: "source.configuration", values: {}, detail: "row 3, column" });
    expect(
      loadProblemOf(
        {
          type: "error",
          error: { code: "source_error", message: "m" },
          source: { errorClass: "limit_exceeded", message: "m" },
        },
        { maxRows: 500 },
      ),
    ).toEqual({ key: "limit_exceeded", values: { max: 500 } });
    expect(
      loadProblemOf({
        type: "error",
        error: { code: "source_error", message: "m" },
        source: { errorClass: "algo-nuevo", message: "m" },
      }).key,
    ).toBe("source.other");
    expect(
      loadProblemOf({
        type: "error",
        error: { code: "conflict", message: "m", details: { reason: "table_taken" } },
        source: null,
      }).key,
    ).toBe("table_taken");
  });
});
