import { describe, expect, it } from "vitest";
import { isAppleReturn, isCrossSiteWrite, isPageLoad, requestIdFrom } from "./request-guard";

const APP = "https://bi.example.test";
const request = (method: string, headers: Record<string, string> = {}) => ({
  method,
  headers: new Headers(headers),
});

describe("peticiones que cambian algo", () => {
  it("se aceptan si vienen de la propia app", () => {
    expect(isCrossSiteWrite(request("POST", { origin: APP }), APP)).toBe(false);
    expect(isCrossSiteWrite(request("POST", { "sec-fetch-site": "same-origin" }), APP)).toBe(false);
  });

  it("se rechazan si vienen de otro sitio", () => {
    for (const origin of [
      "https://otro.example",
      "http://bi.example.test",
      "https://bi.example.test:8443",
      "https://bi.example.test.otro.example",
      "null",
    ]) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
        expect(isCrossSiteWrite(request(method, { origin }), APP)).toBe(true);
      }
    }
    expect(isCrossSiteWrite(request("POST", { "sec-fetch-site": "cross-site" }), APP)).toBe(true);
    expect(isCrossSiteWrite(request("POST", { "sec-fetch-site": "same-site" }), APP)).toBe(true);
  });

  it("leer nunca se rechaza", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(isCrossSiteWrite(request(method, { origin: "https://otro.example" }), APP)).toBe(
        false,
      );
    }
  });

  it("otro programa, sin cabeceras de navegador, pasa: no lleva la cookie de nadie", () => {
    expect(isCrossSiteWrite(request("POST"), APP)).toBe(false);
  });
});

describe("the form Apple brings a person back with (ADR 0383)", () => {
  const RETURN = "/api/auth/oidc/callback/apple";
  const from = (origin: string, method = "POST") => request(method, { origin });

  it("is the only submission of another site that gets in: from Apple, and to its address", () => {
    expect(isCrossSiteWrite(from("https://appleid.apple.com"), APP)).toBe(true);
    expect(isAppleReturn(from("https://appleid.apple.com"), RETURN)).toBe(true);
    for (const path of [
      `${RETURN}/`,
      "/api/auth/oidc/callback/google",
      "/api/auth/oidc/callback",
    ]) {
      expect(isAppleReturn(from("https://appleid.apple.com"), path)).toBe(false);
    }
    for (const origin of ["https://otro.example", "null", "http://appleid.apple.com", APP]) {
      expect(isAppleReturn(from(origin), RETURN)).toBe(false);
    }
    expect(isAppleReturn(request("POST"), RETURN)).toBe(false);
    expect(isAppleReturn(from("https://appleid.apple.com", "DELETE"), RETURN)).toBe(false);
  });
});

describe("identificador de la petición", () => {
  it("conserva uno con forma sana y cambia cualquier otro", () => {
    expect(requestIdFrom(new Headers({ "x-request-id": "abc-123_DEF.456" }))).toBe(
      "abc-123_DEF.456",
    );
    for (const bad of ["corto", "con espacio dentro", 'x"},{"msg":"falso', "a".repeat(65)]) {
      const id = requestIdFrom(new Headers({ "x-request-id": bad }));
      expect(id).not.toBe(bad);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(requestIdFrom(new Headers())).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("carga de una página", () => {
  it("reconoce la navegación del navegador y deja fuera datos, archivos y envíos", () => {
    expect(isPageLoad(request("GET", { "sec-fetch-dest": "document" }))).toBe(true);
    expect(isPageLoad(request("GET", { accept: "text/html,application/xhtml+xml" }))).toBe(true);
    expect(isPageLoad(request("GET", { "sec-fetch-dest": "empty", accept: "text/html" }))).toBe(
      false,
    );
    expect(isPageLoad(request("GET", { rsc: "1", accept: "text/html" }))).toBe(false);
    expect(isPageLoad(request("GET", { accept: "application/json" }))).toBe(false);
    expect(isPageLoad(request("POST", { "sec-fetch-dest": "document" }))).toBe(false);
  });
});
