/**
 * Over https the four cookies of the app carry `__Host-` and `Secure` (CN-02, ADR 0058). Here, the
 * preference ones and that of the sidebar; the session one, in `server/auth/auth.test.ts`.
 */
import { ResponseCookies } from "next/dist/compiled/@edge-runtime/cookies";
import { describe, expect, it } from "vitest";
import { SIDEBAR_COOKIE_NAME } from "../components/shell/constants";
import { cookieName, HOST_PREFIX, preferenceCookieOptions, sidebarCookie } from "./cookie-names";

/** Attributes of a `Set-Cookie` line or of `document.cookie`, in lower case. */
function attributes(line: string): string[] {
  return line.split(";").map((part) => part.trim().toLowerCase());
}

/** What the browser demands to keep a `__Host-` cookie. */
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
