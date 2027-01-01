/**
 * The pre-step sets the security headers on every response and passes to the framework the nonce of
 * each request (ADR 0058). Here it is called directly; the walkthroughs (`e2e/cabeceras.spec.ts`)
 * check it against the served app.
 */
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const ENV = {
  DATABASE_URL: "postgres://usuario:clave@localhost:5432/mixto",
  AUTH_SECRET: "a".repeat(32),
  TICK_SECRET: "b".repeat(32),
  MASTER_KEY: `k1:${randomBytes(32).toString("base64")}`,
  FILES_DIR: "/tmp/mixto",
  LOG_LEVEL: "error",
};

async function proxyFor(appUrl: string, extra: Record<string, string> = {}) {
  vi.resetModules();
  for (const [name, value] of Object.entries({ ...ENV, ...extra, APP_URL: appUrl })) {
    vi.stubEnv(name, value);
  }
  return (await import("./proxy")).proxy;
}

// The first time, importing the pre-step compiles everything it brings: it goes outside a test's
// deadline.
beforeAll(async () => {
  await proxyFor("https://bi.ejemplo.test");
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function request(url: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  return new NextRequest(url, init);
}

function nonceOf(policy: string | null): string {
  const found = policy?.match(/'nonce-([^']+)'/);
  if (!found?.[1]) throw new Error(`policy without nonce: ${policy}`);
  return found[1];
}

describe("cabeceras desde el paso previo", () => {
  it("una página: política con nonce nuevo, que también llega al marco en la petición", async () => {
    const proxy = await proxyFor("http://localhost:3000");
    const response = await proxy(
      // Whoever asks does not choose the nonce: whatever they bring is overwritten.
      request("http://localhost:3000/w/huerto", { headers: { "x-nonce": "elegido-afuera" } }),
    );
    const policy = response.headers.get("content-security-policy");
    const nonce = nonceOf(policy);
    expect(nonce).not.toBe("elegido-afuera");
    expect(response.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("strict-transport-security")).toBeNull();

    const other = await proxy(request("http://localhost:3000/w/huerto"));
    expect(nonceOf(other.headers.get("content-security-policy"))).not.toBe(nonce);
  });

  it("con https suma HSTS y subir a https, en páginas, datos y archivos estáticos", async () => {
    const proxy = await proxyFor("https://bi.ejemplo.test");
    for (const path of ["/login", "/api/health", "/_next/static/chunks/a.js", "/no-existe"]) {
      const response = await proxy(request(`https://bi.ejemplo.test${path}`));
      expect(response.headers.get("strict-transport-security"), path).toBe(
        "max-age=31536000; includeSubDomains",
      );
      expect(response.headers.get("content-security-policy"), path).toContain(
        "upgrade-insecure-requests",
      );
    }
  });

  it("un archivo estático lleva las cabeceras sin nonce y conserva su caché", async () => {
    const proxy = await proxyFor("http://localhost:3000");
    const response = await proxy(request("http://localhost:3000/_next/static/chunks/a.js"));
    expect(response.headers.get("content-security-policy")).toContain(
      "script-src 'self' 'report-sample';",
    );
    expect(response.headers.get("content-security-policy")).not.toContain("nonce");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBeNull();
    expect(response.headers.get("x-middleware-request-x-nonce")).toBeNull();
  });

  it("las rutas con token no mandan su dirección ni se indexan", async () => {
    const proxy = await proxyFor("http://localhost:3000");
    for (const path of ["/invite/abc", "/reset-password/abc"]) {
      const response = await proxy(request(`http://localhost:3000${path}`));
      expect(response.headers.get("referrer-policy"), path).toBe("strict-origin");
      expect(response.headers.get("x-robots-tag"), path).toBe("noindex, nofollow");
    }
    const listing = await proxy(request("http://localhost:3000/invite"));
    expect(listing.headers.get("referrer-policy")).toBe("same-origin");
  });

  it("con un proveedor de identidad configurado, los formularios siguen yendo solo a la app", async () => {
    const proxy = await proxyFor("https://bi.ejemplo.test", {
      OIDC_ISSUER: "https://id.ejemplo.test/realms/uno",
      OIDC_CLIENT_ID: "cliente",
      OIDC_CLIENT_SECRET: "secreto-inventado",
    });
    for (const path of ["/login", "/api/auth/oidc/start", "/_next/static/chunks/a.js"]) {
      const policy = (await proxy(request(`https://bi.ejemplo.test${path}`))).headers.get(
        "content-security-policy",
      );
      expect(policy, path).toMatch(/(^|; )form-action 'self'(;|$)/);
      expect(policy, path).not.toContain("id.ejemplo.test");
    }
  });

  it("lo que el propio paso previo rechaza también lleva las cabeceras", async () => {
    const proxy = await proxyFor("https://bi.ejemplo.test");
    const response = await proxy(
      request("https://bi.ejemplo.test/api/health", {
        method: "POST",
        headers: { origin: "https://otro.ejemplo.test" },
      }),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("strict-transport-security")).not.toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
