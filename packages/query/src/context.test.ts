/**
 * Variables de contexto: lo que pone el servidor y cómo se revisa. La zona horaria es un dato
 * de la prueba.
 */
import { AppError } from "@mixto/core";
import { describe, expect, it } from "vitest";
import {
  assertQueryContext,
  brokenTextAt,
  CONTEXT_VARIABLES,
  contextValues,
  isContextVariable,
  type QueryContext,
  todayOf,
} from "./context";
import { PACKAGE_NAME } from "./index";

const CONTEXT: QueryContext = {
  user: { email: "luis@ejemplo.test", groups: ["sur", "norte", "sur"] },
  workspace: { timezone: "Australia/Sydney", weekStart: 7 },
  now: new Date("2031-06-04T15:30:12.999Z"),
};

describe("variables de contexto", () => {
  it("son cuatro y nada más", () => {
    expect(CONTEXT_VARIABLES).toEqual(["user.email", "user.groups", "workspace.timezone", "now"]);
    expect(isContextVariable("user.email")).toBe(true);
    expect(isContextVariable("user.password")).toBe(false);
    expect(PACKAGE_NAME).toBe("@mixto/query");
  });

  it("dan sus valores con tipo, los grupos ordenados y sin repetir", () => {
    expect(contextValues("user.email", CONTEXT)).toEqual([
      { type: "text", value: "luis@ejemplo.test" },
    ]);
    expect(contextValues("user.groups", CONTEXT)).toEqual([
      { type: "text", value: "norte" },
      { type: "text", value: "sur" },
    ]);
    expect(contextValues("workspace.timezone", CONTEXT)).toEqual([
      { type: "text", value: "Australia/Sydney" },
    ]);
    expect(contextValues("now", CONTEXT)).toEqual([
      { type: "datetime", value: "2031-06-04T15:30:12Z" },
    ]);
  });

  it("hoy es el día de la zona del espacio", () => {
    expect(todayOf(CONTEXT)).toBe("2031-06-05");
  });

  it("un contexto mal armado es un error del servidor", () => {
    const broken: QueryContext[] = [
      { ...CONTEXT, workspace: { ...CONTEXT.workspace, timezone: "Nada/Nada" } },
      { ...CONTEXT, workspace: { ...CONTEXT.workspace, weekStart: 0 } },
      { ...CONTEXT, workspace: { ...CONTEXT.workspace, weekStart: 1.5 } },
      { ...CONTEXT, now: new Date(Number.NaN) },
      { ...CONTEXT, user: { email: "x", groups: [1] as unknown as string[] } },
    ];
    for (const context of broken) {
      expect(() => assertQueryContext(context)).toThrow(AppError);
    }
    expect(() => assertQueryContext(CONTEXT)).not.toThrow();
  });
});

describe("texto roto", () => {
  it("encuentra el carácter nulo y las mitades sueltas de un par", () => {
    expect(brokenTextAt("hola 🧪")).toBe(-1);
    expect(brokenTextAt("ab\u0000")).toBe(2);
    expect(brokenTextAt("a\ud800b")).toBe(1);
    expect(brokenTextAt("a\udc00")).toBe(1);
    expect(brokenTextAt("\ud800")).toBe(0);
  });
});
