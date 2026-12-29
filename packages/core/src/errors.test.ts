import { describe, expect, it, vi } from "vitest";
import { AppError, isAppError, toPublicError } from "./errors";

describe("AppError", () => {
  it("lleva código y estado HTTP estables", () => {
    const e = new AppError("forbidden", "No access", { details: { action: "x" } });
    expect(e.status).toBe(403);
    expect(isAppError(e)).toBe(true);
    expect(isAppError(new Error("x"))).toBe(false);
  });

  it("la forma pública no filtra errores internos", () => {
    const cause = new Error("password=abc");
    expect(toPublicError(new AppError("internal", "db down", { cause }))).toEqual({
      code: "internal",
      message: "Internal error",
    });
    expect(toPublicError(new TypeError("boom"))).toEqual({
      code: "internal",
      message: "Internal error",
    });
  });

  it("una falla de la fuente de datos sale con su detalle, no como error interno", () => {
    const e = new AppError("source_error", "Query rejected", {
      details: { errorClass: "syntax" },
    });
    expect(e.status).toBe(424);
    expect(toPublicError(e)).toEqual({
      code: "source_error",
      message: "Query rejected",
      details: { errorClass: "syntax" },
    });
  });

  it("la forma pública conserva los errores del cliente", () => {
    expect(toPublicError(new AppError("not_found", "Missing"))).toEqual({
      code: "not_found",
      message: "Missing",
    });
  });

  describe("entre dos copias del módulo", () => {
    // The app builds the screens and the API routes separately: each brings its copy of this
    // module, and errors cross from one to the other through objects that live in the process.
    async function otherCopy() {
      vi.resetModules();
      return await import("./errors");
    }

    it("un error creado por otra copia se reconoce y conserva su forma pública", async () => {
      const other = await otherCopy();
      expect(other.AppError).not.toBe(AppError);
      const foreign: unknown = new other.AppError("not_found", "Missing", {
        details: { reason: "unknown_connector" },
      });
      expect(isAppError(foreign)).toBe(true);
      expect(foreign instanceof AppError).toBe(true);
      expect(toPublicError(foreign)).toEqual({
        code: "not_found",
        message: "Missing",
        details: { reason: "unknown_connector" },
      });
      // And the other way round.
      expect(other.isAppError(new AppError("forbidden", "No"))).toBe(true);
    });

    it("lo que no es un error de la app sigue sin serlo", () => {
      const lookalike = { name: "AppError", code: "not_found", status: 404, details: {} };
      for (const value of [new Error("x"), lookalike, null, undefined, "AppError", 404]) {
        expect(isAppError(value)).toBe(false);
        expect(value instanceof AppError).toBe(false);
      }
    });

    it("la marca no aparece entre las propiedades del error", () => {
      const error = new AppError("conflict", "Taken");
      expect(Object.getOwnPropertySymbols(error)).toEqual([]);
      expect(Object.keys(error).sort()).toEqual(["code", "details", "name", "status"]);
    });

    it("una clase hija sin marca propia se reconoce por su prototipo", () => {
      class Special extends AppError {}
      expect(new Special("internal", "x") instanceof Special).toBe(true);
      expect(new AppError("internal", "x") instanceof Special).toBe(false);
      expect(new Special("internal", "x") instanceof AppError).toBe(true);
    });
  });
});
