import { describe, expect, it } from "vitest";
import { isTokenPath, pathForLog, safeReturnPath } from "./paths";

describe("ruta a la que volver después de entrar", () => {
  it("acepta rutas de la misma app", () => {
    expect(safeReturnPath("/")).toBe("/");
    expect(safeReturnPath("/p/ventas?mes=3#detalle")).toBe("/p/ventas?mes=3#detalle");
  });

  it("cambia por el inicio todo lo que apunte fuera", () => {
    for (const value of [
      "https://otro.example/x",
      "//otro.example/x",
      "/\\otro.example",
      "\\\\otro.example",
      "javascript:alert(1)",
      "otro",
      "/a\nb",
      "/\totro.example",
      "",
      undefined,
      null,
      42,
      `/${"a".repeat(3000)}`,
    ]) {
      expect(safeReturnPath(value)).toBe("/");
    }
  });

  it("no vuelve a la pantalla de entrada", () => {
    expect(safeReturnPath("/login")).toBe("/");
    expect(safeReturnPath("/login?next=/x")).toBe("/");
  });
});

describe("ruta que va al registro", () => {
  it("no lleva el token de un enlace de un solo uso", () => {
    const token = "a".repeat(43);
    expect(pathForLog(`/reset-password/${token}`)).toBe("/reset-password/[token]");
    expect(pathForLog(`/invite/${token}`)).toBe("/invite/[token]");
    expect(pathForLog(`/reset-password/${token}/algo`)).not.toContain(token);
  });

  it("deja igual las demás rutas", () => {
    for (const path of [
      "/",
      "/login",
      "/reset-password",
      "/reset-password/",
      "/w/espacio/settings",
    ])
      expect(pathForLog(path)).toBe(path);
  });
});

describe("rutas con un token de un solo uso (ADR 0058)", () => {
  it("reconoce la invitación y el cambio de contraseña con su token", () => {
    expect(isTokenPath("/invite/abc")).toBe(true);
    expect(isTokenPath("/reset-password/abc")).toBe(true);
    expect(isTokenPath("/invite/abc/algo")).toBe(true);
  });

  it("no confunde otras rutas", () => {
    for (const path of [
      "/",
      "/invite",
      "/invite/",
      "/invitex/abc",
      "/reset-password",
      "/w/invite/a",
    ])
      expect(isTokenPath(path), path).toBe(false);
  });
});
