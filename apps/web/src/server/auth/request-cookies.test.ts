/**
 * La cabecera `cookie` que `getSession` arma con lo que el marco tiene a mano (ADR 0112). Tiene que
 * llegarle a la librería igual que la mandaría el navegador: la firma de la cookie de sesión lleva
 * caracteres que se codifican (`+`, `/`, `=`).
 */
import { describe, expect, it } from "vitest";
import { cookieHeader } from "./request-cookies";

describe("cookieHeader", () => {
  it("codifica cada valor como al ponerlo, y lo decodificado vuelve a ser lo mismo", () => {
    const signed = "UnTokenDePrueba0123456789abcdef.Zm9v+YmFy/YmF6=";
    const header = cookieHeader([
      { name: "mixto.session_token", value: signed },
      { name: "otra", value: "a b;c" },
    ]);
    expect(header).toBe(
      `mixto.session_token=${encodeURIComponent(signed)}; otra=${encodeURIComponent("a b;c")}`,
    );
    const pairs = header.split("; ").map((pair) => pair.split("="));
    expect(pairs.map(([name, value]) => [name, decodeURIComponent(value ?? "")])).toEqual([
      ["mixto.session_token", signed],
      ["otra", "a b;c"],
    ]);
  });

  it("deja fuera las cookies que se acaban de quitar (sin valor)", () => {
    expect(
      cookieHeader([
        { name: "mixto.session_token", value: "" },
        { name: "otra", value: "1" },
      ]),
    ).toBe("otra=1");
    expect(cookieHeader([])).toBe("");
  });
});
