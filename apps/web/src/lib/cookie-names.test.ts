/**
 * Por https las cuatro cookies de la app llevan `__Host-` y `Secure` (CN-02, ADR 0058). Aquí, las
 * de preferencia y la de la barra lateral; la de sesión, en `server/auth/auth.test.ts`.
 */
import { ResponseCookies } from "next/dist/compiled/@edge-runtime/cookies";
import { describe, expect, it } from "vitest";
import { SIDEBAR_COOKIE_NAME } from "../components/shell/constants";
import { cookieName, HOST_PREFIX, preferenceCookieOptions, sidebarCookie } from "./cookie-names";

/** Atributos de una línea `Set-Cookie` o de `document.cookie`, en minúsculas. */
function attributes(line: string): string[] {
  return line.split(";").map((part) => part.trim().toLowerCase());
}

/** Lo que el navegador exige para guardar una cookie `__Host-`. */
function expectHostRules(line: string) {
  const parts = attributes(line);
  expect(line.startsWith(HOST_PREFIX)).toBe(true);
  expect(parts).toContain("secure");
  expect(parts).toContain("path=/");
  expect(parts.some((part) => part.startsWith("domain="))).toBe(false);
}

describe("cookies de la app", () => {
  it("por https llevan __Host-; por http, el nombre de siempre", () => {
    expect(cookieName("mixto-mode", true)).toBe("__Host-mixto-mode");
    expect(cookieName("mixto-mode", false)).toBe("mixto-mode");
  });

  it("las de preferencia, escritas por el servidor, cumplen las reglas de __Host- con https", () => {
    for (const base of ["mixto-mode", "mixto-locale"]) {
      const headers = new Headers();
      new ResponseCookies(headers).set({
        name: cookieName(base, true),
        value: "x",
        ...preferenceCookieOptions(true),
      });
      const [line = ""] = headers.getSetCookie();
      expectHostRules(line);
      expect(attributes(line)).toContain("httponly");
    }
  });

  it("las de preferencia por http no piden https", () => {
    const headers = new Headers();
    new ResponseCookies(headers).set({
      name: cookieName("mixto-mode", false),
      value: "x",
      ...preferenceCookieOptions(false),
    });
    const [line = ""] = headers.getSetCookie();
    expect(line.startsWith("mixto-mode=x")).toBe(true);
    expect(attributes(line)).not.toContain("secure");
  });

  it("la de la barra lateral, escrita por el navegador, también", () => {
    const secure = sidebarCookie("collapsed", true);
    expect(secure.startsWith(`${HOST_PREFIX}${SIDEBAR_COOKIE_NAME}=collapsed;`)).toBe(true);
    expectHostRules(secure);
    const plain = sidebarCookie("expanded", false);
    expect(plain.startsWith(`${SIDEBAR_COOKIE_NAME}=expanded;`)).toBe(true);
    expect(attributes(plain)).not.toContain("secure");
  });
});
