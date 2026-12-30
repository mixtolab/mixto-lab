/**
 * The actions that save the color mode and the language write their cookie with `__Host-` and
 * `Secure` when the app goes over https, and without a prefix over http (CN-02, ADR 0058). What the
 * browser really receives is checked by `e2e/cabeceras.spec.ts`.
 */
import { ResponseCookies } from "next/dist/compiled/@edge-runtime/cookies";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ https: false, headers: new Headers() }));

vi.mock("@/server/config", () => ({ servedOverHttps: () => state.https }));
vi.mock("next/headers", () => ({
  cookies: async () => new ResponseCookies(state.headers),
}));

const { setLocaleAction, setModeAction } = await import("./preferences");

function written(): string[] {
  return state.headers.getSetCookie();
}

function attributes(line: string): string[] {
  return line.split(";").map((part) => part.trim().toLowerCase());
}

describe("acciones de preferencias", () => {
  beforeEach(() => {
    state.headers = new Headers();
  });

  it("por https, el modo y el idioma van con __Host-, Secure, ruta raíz y sin dominio", async () => {
    state.https = true;
    await setModeAction("dark");
    await setLocaleAction("en");
    const [mode = "", locale = ""] = written();
    expect(mode.startsWith("__Host-mixto-mode=dark;")).toBe(true);
    expect(locale.startsWith("__Host-mixto-locale=en;")).toBe(true);
    for (const line of [mode, locale]) {
      const parts = attributes(line);
      expect(parts).toContain("secure");
      expect(parts).toContain("path=/");
      expect(parts).toContain("httponly");
      expect(parts.some((part) => part.startsWith("domain="))).toBe(false);
    }
  });

  it("por http, el nombre de siempre y sin Secure", async () => {
    state.https = false;
    await setModeAction("light");
    const [mode = ""] = written();
    expect(mode.startsWith("mixto-mode=light;")).toBe(true);
    expect(attributes(mode)).not.toContain("secure");
  });

  it("un valor que no es un modo ni un idioma no se guarda", async () => {
    await expect(setModeAction("rojo")).rejects.toThrow();
    await expect(setLocaleAction("xx")).rejects.toThrow();
    expect(written()).toEqual([]);
  });
});
