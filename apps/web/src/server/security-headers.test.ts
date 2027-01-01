import { describe, expect, it } from "vitest";
import {
  CLEAR_SITE_DATA,
  contentSecurityPolicy,
  HSTS,
  isStaticAsset,
  newNonce,
  type PolicyOptions,
  policyOptionsFor,
  securityHeaders,
} from "./security-headers";

const HTTP: PolicyOptions = { https: false, development: false };
const HTTPS: PolicyOptions = { https: true, development: false };

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((part) => {
      const [name = "", ...values] = part.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

const header = (list: Array<[string, string]>, name: string) =>
  list.find(([key]) => key === name)?.[1];

describe("política de contenido", () => {
  it("con nonce, solo corre lo que lo lleva: sin 'unsafe-inline' ni 'unsafe-eval'", () => {
    const d = directives(contentSecurityPolicy("abc123", HTTP));
    expect(d.get("script-src")).toEqual([
      "'self'",
      "'nonce-abc123'",
      "'strict-dynamic'",
      "'report-sample'",
    ]);
    expect(d.get("style-src")).toEqual(["'self'", "'nonce-abc123'", "'report-sample'"]);
    expect(d.get("default-src")).toEqual(["'self'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'none'"]);
    expect(d.get("frame-ancestors")).toEqual(["'none'"]);
    expect(d.get("form-action")).toEqual(["'self'"]);
    expect(d.get("img-src")).toEqual(["'self'", "data:"]);
    expect(d.get("connect-src")).toEqual(["'self'"]);
    expect(d.has("upgrade-insecure-requests")).toBe(false);
    for (const [name, values] of d) {
      for (const value of values) expect(value, name).not.toMatch(/unsafe|^\*$|^https?:$/);
      // `data:` only for images (the connectors' drawings).
      if (name !== "img-src") expect(values, name).not.toContain("data:");
    }
  });

  it("sin nonce (archivo estático) no deja nada en línea", () => {
    const d = directives(contentSecurityPolicy(null, HTTP));
    expect(d.get("script-src")).toEqual(["'self'", "'report-sample'"]);
    expect(d.get("style-src")).toEqual(["'self'", "'report-sample'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
  });

  it("con https, pide al navegador subir a https lo que se cuele por http", () => {
    expect(directives(contentSecurityPolicy("n", HTTPS)).has("upgrade-insecure-requests")).toBe(
      true,
    );
  });

  it("los formularios solo van a la app, también con un proveedor de identidad configurado", () => {
    // Signing in with the provider starts on an app route that responds a page, not a redirect: the
    // policy does not have to name any outside origin (review).
    const installation = {
      APP_URL: "https://bi.ejemplo.test",
      OIDC_ISSUER: "https://id.ejemplo.test/realms/uno",
    };
    const withProvider = policyOptionsFor(installation, "production");
    for (const options of [HTTP, HTTPS, withProvider]) {
      for (const nonce of ["n", null]) {
        const policy = contentSecurityPolicy(nonce, options);
        expect(directives(policy).get("form-action")).toEqual(["'self'"]);
        expect(policy).not.toContain("id.ejemplo.test");
      }
    }
  });

  it("solo en desarrollo abre 'unsafe-eval' y estilos en línea; la construcción, nunca", () => {
    const dev = directives(contentSecurityPolicy("n", { ...HTTP, development: true }));
    expect(dev.get("script-src")).toContain("'unsafe-eval'");
    expect(dev.get("style-src")).toEqual(["'self'", "'unsafe-inline'", "'report-sample'"]);
    for (const nodeEnv of ["production", "test", undefined]) {
      const options = policyOptionsFor({ APP_URL: "https://bi.ejemplo.test" }, nodeEnv);
      expect(options.development).toBe(false);
      expect(contentSecurityPolicy("n", options)).not.toMatch(/unsafe/);
    }
    expect(policyOptionsFor({ APP_URL: "http://localhost:3000" }, "development").development).toBe(
      true,
    );
  });

  it("cada nonce es nuevo: 16 bytes al azar en base64", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newNonce()));
    expect(seen.size).toBe(200);
    for (const nonce of seen) {
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    }
  });
});

describe("cabeceras de cada respuesta", () => {
  const page = { pathname: "/w/huerto", nonce: "n1", tokenPath: false };

  it("sin https: política, nosniff, dirección solo dentro de la app, sin copia y sin HSTS", () => {
    const list = securityHeaders(page, HTTP);
    expect(header(list, "content-security-policy")).toBe(contentSecurityPolicy("n1", HTTP));
    expect(header(list, "x-content-type-options")).toBe("nosniff");
    expect(header(list, "referrer-policy")).toBe("same-origin");
    expect(header(list, "cache-control")).toBe("no-store");
    expect(header(list, "strict-transport-security")).toBeUndefined();
    expect(header(list, "x-robots-tag")).toBeUndefined();
  });

  it("con https suma HSTS de un año con subdominios", () => {
    expect(header(securityHeaders(page, HTTPS), "strict-transport-security")).toBe(HSTS);
    expect(HSTS).toBe("max-age=31536000; includeSubDomains");
  });

  it("una ruta con token no manda su dirección a nadie y no se indexa", () => {
    const list = securityHeaders({ pathname: "/invite/x", nonce: "n", tokenPath: true }, HTTPS);
    // Only the site. With `no-referrer` the browser would send its forms with `Origin: null`, and the
    // guard of `proxy.ts` would reject them.
    expect(header(list, "referrer-policy")).toBe("strict-origin");
    expect(header(list, "x-robots-tag")).toBe("noindex, nofollow");
  });

  it("un archivo estático guarda su propia caché, con las demás cabeceras", () => {
    const pathname = "/_next/static/chunks/abc.js";
    expect(isStaticAsset(pathname)).toBe(true);
    const list = securityHeaders({ pathname, nonce: null, tokenPath: false }, HTTPS);
    expect(header(list, "cache-control")).toBeUndefined();
    expect(header(list, "x-content-type-options")).toBe("nosniff");
    expect(header(list, "strict-transport-security")).toBe(HSTS);
    expect(header(list, "content-security-policy")).toBe(contentSecurityPolicy(null, HTTPS));
  });

  it("solo la carpeta de la construcción es estática", () => {
    for (const pathname of ["/", "/_next/staticx", "/api/_next/static/x", "/favicon.ico"]) {
      expect(isStaticAsset(pathname), pathname).toBe(false);
    }
  });

  it("salir pide borrar la caché y lo guardado, no las cookies de todo el dominio", () => {
    expect(CLEAR_SITE_DATA).toBe('"cache", "storage"');
    expect(CLEAR_SITE_DATA).not.toContain("cookies");
  });
});
