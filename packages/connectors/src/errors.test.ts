import { AppError, toPublicError } from "@mixto/core";
import { describe, expect, it, vi } from "vitest";
import {
  isSourceError,
  MAX_SOURCE_MESSAGE_LENGTH,
  SOURCE_ERROR_CLASSES,
  SourceError,
  sourceErrorClass,
  sourceErrorFromData,
  toSourceErrorData,
} from "./errors";

describe("errores de la fuente", () => {
  it("son siete clases fijas", () => {
    expect(SOURCE_ERROR_CLASSES).toEqual([
      "configuration",
      "authentication",
      "permission",
      "syntax",
      "limit_exceeded",
      "timeout",
      "unavailable",
    ]);
  });

  it("cada clase sale por la API con su clase y el mensaje fijo, sin el mensaje original", () => {
    for (const errorClass of SOURCE_ERROR_CLASSES) {
      const error = new SourceError(errorClass, "The source said no", {
        sourceMessage: "ERROR 42: nope",
      });
      expect(error).toBeInstanceOf(AppError);
      expect(error.code).toBe("source_error");
      expect(error.status).toBe(424);
      expect(error.errorClass).toBe(errorClass);
      expect(error.sourceMessage).toBe("ERROR 42: nope");
      expect(toPublicError(error)).toEqual({
        code: "source_error",
        message: "The source said no",
        details: { errorClass },
      });
    }
  });

  it("el mensaje original puede traer un dato de una fila: no sale si nadie lo pide", () => {
    // Así contesta una fuente cuando un valor no calza con su tipo: repite el valor.
    const error = new SourceError("syntax", "The source rejected the query", {
      sourceMessage: 'invalid input syntax for type integer: "sueldo-de-otra-persona-4d1e"',
    });
    const reachesAnyone = JSON.stringify([toPublicError(error), error.message, error.details]);
    expect(reachesAnyone).not.toContain("sueldo-de-otra-persona-4d1e");
    // Quien tiene permiso lo recibe porque la ruta lo pide a propósito.
    expect(toSourceErrorData(error)?.sourceMessage).toContain("sueldo-de-otra-persona-4d1e");
  });

  it("sin mensaje original, el error no lo trae", () => {
    const error = new SourceError("timeout", "Too slow", { sourceMessage: "" });
    expect(error.sourceMessage).toBeUndefined();
    expect(error.details).toEqual({ errorClass: "timeout" });
    expect(toSourceErrorData(error)).toEqual({ errorClass: "timeout", message: "Too slow" });
  });

  it("guarda la causa, que nunca sale hacia afuera", () => {
    const cause = new Error("socket hang up");
    const error = new SourceError("unavailable", "Could not connect", { cause });
    expect(error.cause).toBe(cause);
    expect(JSON.stringify(toPublicError(error))).not.toContain("socket hang up");
  });

  it("oculta la contraseña escrita dentro de una dirección", () => {
    const error = new SourceError(
      "unavailable",
      "Could not connect to db://ana:clave-de-prueba-7f3a@datos.ejemplo.test/ventas",
      { sourceMessage: "connect failed: db://ana:clave-de-prueba-7f3a@datos.ejemplo.test" },
    );
    expect(JSON.stringify([error.message, error.details, toSourceErrorData(error)])).not.toContain(
      "clave-de-prueba-7f3a",
    );
    expect(error.message).toContain("datos.ejemplo.test");
    expect(error.sourceMessage).toContain("datos.ejemplo.test");
  });

  it("corta un mensaje original demasiado largo", () => {
    const error = new SourceError("syntax", "Bad query", { sourceMessage: "x".repeat(10_000) });
    expect(error.sourceMessage).toHaveLength(MAX_SOURCE_MESSAGE_LENGTH + 1);
  });

  it("reconoce la clase de un error, y nada más", () => {
    expect(sourceErrorClass(new SourceError("syntax", "Bad query"))).toBe("syntax");
    expect(isSourceError(new SourceError("syntax", "Bad query"))).toBe(true);
    expect(sourceErrorClass(new AppError("forbidden", "No"))).toBeNull();
    expect(sourceErrorClass(new Error("boom"))).toBeNull();
    // Un error con el código pero sin una clase conocida no cuenta.
    const strange = new AppError("source_error", "?", { details: { errorClass: "weird" } });
    expect(isSourceError(strange)).toBe(false);
  });

  it("va y vuelve como datos sin perder nada", () => {
    const error = new SourceError("permission", "Not allowed", { sourceMessage: "denied" });
    const data = toSourceErrorData(error);
    expect(data).toEqual({
      errorClass: "permission",
      message: "Not allowed",
      sourceMessage: "denied",
    });
    expect(toSourceErrorData(new Error("boom"))).toBeNull();
    if (data === null) return;
    const again = sourceErrorFromData(data);
    expect(again.errorClass).toBe("permission");
    expect(toSourceErrorData(again)).toEqual(data);
    expect(toSourceErrorData(new SourceError("timeout", "Slow"))).toEqual({
      errorClass: "timeout",
      message: "Slow",
    });
  });

  describe("entre dos copias del módulo", () => {
    // Las pantallas y las rutas de la API traen cada una su copia; el registro de conectores y
    // la puerta a la red viven en el proceso y los usan las dos.
    async function otherCopy() {
      vi.resetModules();
      return await import("./errors");
    }

    it("un error de la fuente creado por otra copia conserva su clase", async () => {
      const other = await otherCopy();
      expect(other.SourceError).not.toBe(SourceError);
      const foreign: unknown = new other.SourceError("configuration", "Not allowed", {
        sourceMessage: "blocked",
      });
      expect(foreign instanceof SourceError).toBe(true);
      expect(foreign instanceof AppError).toBe(true);
      expect(isSourceError(foreign)).toBe(true);
      expect(sourceErrorClass(foreign)).toBe("configuration");
      expect(toSourceErrorData(foreign)).toEqual({
        errorClass: "configuration",
        message: "Not allowed",
        sourceMessage: "blocked",
      });
      expect(toPublicError(foreign)).toEqual({
        code: "source_error",
        message: "Not allowed",
        details: { errorClass: "configuration" },
      });
    });

    it("un error de la app que no es de la fuente no pasa por uno", async () => {
      const other = await otherCopy();
      for (const value of [
        new AppError("source_error", "x", { details: { errorClass: "syntax" } }),
        new AppError("not_found", "x"),
        new Error("x"),
        { name: "SourceError", errorClass: "syntax" },
      ]) {
        expect(value instanceof SourceError).toBe(false);
        expect(value instanceof other.SourceError).toBe(false);
      }
    });
  });
});
