/**
 * Starting the sign-in with the identity provider (ADR 0058, review changes): the route responds
 * with a page of the app with `Refresh`, never a redirect to the provider, and leaves the flow
 * cookie. What the flow does is tested in `server/auth/oidc.test.ts`; here the provider is swapped
 * for one that answers what each test asks.
 *
 * With `purpose=reauth` (ADR 0117) the route asks for the session of whoever arrives and seals it
 * in the flow.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const TARGET = "https://entrada.ejemplo.test/oauth2/authorize?client_id=mixto&state=abc&nonce=def";

const state = vi.hoisted(() => ({
  configured: true,
  secure: false,
  begin: (_next: unknown): Promise<{ redirectTo: string; flowCookie: string }> =>
    Promise.reject(new Error("sin respuesta preparada")),
  beginCalls: [] as unknown[],
  beginOptions: [] as unknown[],
  session: null as { user: { id: string }; session: { id: string } } | null,
  sessionReads: 0,
  cookies: [] as Array<{ name: string; value: string; attributes: Record<string, unknown> }>,
  /** Which header the requester's address comes from, and which intermediaries were declared. */
  addressConfig: {
    CLIENT_IP_HEADER: undefined as string | undefined,
    TRUSTED_PROXIES: [] as string[],
  },
}));

vi.mock("@/server/config", () => ({
  getConfig: () => ({
    LOG_LEVEL: "error",
    APP_URL: "https://bi.ejemplo.test",
    ...state.addressConfig,
  }),
}));
vi.mock("@/server/auth/instance", () => ({
  getOidc: () =>
    state.configured
      ? {
          begin: (next: unknown, options: unknown) => {
            state.beginCalls.push(next);
            state.beginOptions.push(options);
            return state.begin(next);
          },
        }
      : null,
  usesSecureCookies: () => state.secure,
}));
vi.mock("@/server/auth", () => ({
  getSession: async () => {
    state.sessionReads += 1;
    return state.session;
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (name: string, value: string, attributes: Record<string, unknown>) => {
      state.cookies.push({ name, value, attributes });
    },
  }),
}));
vi.mock("next-intl/server", () => ({
  getLocale: async () => "es",
  getTranslations: async (namespace: string) => (key: string) => `${namespace}.${key}`,
}));

const { POST } = await import("./route");
const { OidcRateLimitedError } = await import("@/server/auth/oidc");
const { NextRequest } = await import("next/server");

function send(fields: Record<string, string> = {}, headers: Record<string, string> = {}) {
  return POST(
    new NextRequest("https://bi.ejemplo.test/api/auth/oidc/start", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(fields).toString(),
    }),
  );
}

describe("empezar la entrada con el proveedor", () => {
  beforeEach(() => {
    state.configured = true;
    state.secure = false;
    state.begin = async () => ({ redirectTo: TARGET, flowCookie: "flujo-sellado" });
    state.beginCalls.length = 0;
    state.beginOptions.length = 0;
    state.cookies.length = 0;
    state.session = null;
    state.sessionReads = 0;
    state.addressConfig = { CLIENT_IP_HEADER: undefined, TRUSTED_PROXIES: [] };
  });

  it("responde una página de la app con Refresh, no una redirección, y deja la cookie del flujo", async () => {
    const response = await send({ next: "/w/huerto/datasets" });
    // A redirect to the provider would be blocked by `form-action` when the submit is the
    // browser's.
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("refresh")).toBe(`0;url=${TARGET}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await response.text();
    expect(html).toContain(
      `<a href="${TARGET.replaceAll("&", "&amp;")}">auth.signIn.handoff.link</a>`,
    );
    expect(html).toContain("<title>auth.signIn.handoff.title</title>");
    expect(state.beginCalls).toEqual(["/w/huerto/datasets"]);
    expect(state.cookies).toEqual([
      {
        name: "mixto.oidc_flow",
        value: "flujo-sellado",
        attributes: expect.objectContaining({
          httpOnly: true,
          sameSite: "lax",
          secure: false,
          path: "/",
        }),
      },
    ]);
  });

  it("por https la cookie del flujo va con __Host- y Secure", async () => {
    state.secure = true;
    await send();
    expect(state.cookies).toHaveLength(1);
    expect(state.cookies[0]?.name).toBe("__Host-mixto.oidc_flow");
    expect(state.cookies[0]?.attributes).toMatchObject({ secure: true, path: "/", httpOnly: true });
    expect(state.cookies[0]?.attributes).not.toHaveProperty("domain");
  });

  it("a dónde volver se limpia: una dirección de afuera queda en el inicio", async () => {
    await send({ next: "https://otro.ejemplo.test/robo" });
    await send();
    expect(state.beginCalls).toEqual(["/", "/"]);
  });

  it("un formulario que pasa el tope se trata como vacío y no se lee entero (ADR 0231)", async () => {
    await send({ next: "/w/huerto", relleno: "a".repeat(16 * 1024) });
    expect(state.beginCalls).toEqual(["/"]);
  });

  it("un cuerpo que no es del tipo del formulario se trata como vacío", async () => {
    const parts = new FormData();
    parts.set("next", "/w/huerto");
    await POST(
      new NextRequest("https://bi.ejemplo.test/api/auth/oidc/start", {
        method: "POST",
        body: parts,
      }),
    );
    await send({ next: "/w/huerto" }, { "content-type": "text/plain" });
    expect(state.beginCalls).toEqual(["/", "/"]);
  });

  it("si el proveedor no responde, vuelve a la pantalla de entrada con su aviso y sin cookie", async () => {
    state.begin = () => Promise.reject(new Error("el proveedor no contesta"));
    const response = await send({ next: "/w/huerto" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://bi.ejemplo.test/login?error=oidc_failed&next=%2Fw%2Fhuerto",
    );
    expect(response.headers.get("refresh")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(state.cookies).toEqual([]);
  });

  it("si la dirección del proveedor no es http ni https, no manda a nadie ahí", async () => {
    state.begin = async () => ({ redirectTo: "javascript:alert(1)", flowCookie: "flujo-sellado" });
    const response = await send();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://bi.ejemplo.test/login?error=oidc_failed",
    );
    expect(response.headers.get("refresh")).toBeNull();
    expect(state.cookies).toEqual([]);
  });

  it("sin proveedor configurado, la ruta no existe", async () => {
    state.configured = false;
    const response = await send();
    expect(response.status).toBe(404);
    expect(state.cookies).toEqual([]);
  });

  it("una entrada normal no lee la sesión ni pide volver a identificarse", async () => {
    state.session = { user: { id: "persona-1" }, session: { id: "sesion-1" } };
    await send({ next: "/w/huerto", purpose: "otra-cosa" });
    expect(state.sessionReads).toBe(0);
    expect(state.beginOptions).toEqual([{ request: expect.objectContaining({ address: null }) }]);
  });

  it("le pasa al flujo la dirección de quien pide, de la cabecera que dijo la instalación (ADR 0133)", async () => {
    state.addressConfig = { CLIENT_IP_HEADER: "x-real-ip", TRUSTED_PROXIES: [] };
    await send({ next: "/" }, { "x-real-ip": "203.0.113.40", "x-request-id": "pedido-1" });
    expect(state.beginOptions).toEqual([
      { request: expect.objectContaining({ address: "203.0.113.40", requestId: "pedido-1" }) },
    ]);
  });

  it("detrás de un intermediario declarado, la dirección es la de quien pide, no la del intermediario", async () => {
    state.addressConfig = { CLIENT_IP_HEADER: "x-forwarded-for", TRUSTED_PROXIES: ["10.0.0.0/8"] };
    await send({ next: "/" }, { "x-forwarded-for": "203.0.113.40, 10.1.2.3" });
    expect(state.beginOptions).toEqual([
      { request: expect.objectContaining({ address: "203.0.113.40" }) },
    ]);
  });

  it("sin cabecera configurada no se le pasa ninguna dirección, aunque la petición traiga una", async () => {
    await send({ next: "/" }, { "x-real-ip": "203.0.113.40", "x-forwarded-for": "203.0.113.41" });
    expect(state.beginOptions).toEqual([{ request: expect.objectContaining({ address: null }) }]);
  });

  it("pasado el tope de inicios, vuelve a la pantalla de entrada con el aviso del límite y sin cookie", async () => {
    state.begin = () => Promise.reject(new OidcRateLimitedError(60));
    const response = await send({ next: "/w/huerto" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://bi.ejemplo.test/login?error=oidc_rate_limited&next=%2Fw%2Fhuerto",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(state.cookies).toEqual([]);
  });

  it("reconoce el rechazo del límite aunque lo lance otra copia del módulo", async () => {
    // The flow is one per process and is built by the copy that first asks for it: almost always
    // that of the sign-in screen, which is opened before pressing the button. The route brings
    // another copy of `oidc.ts` (see `AppError` in `@mixto/core`): the rejection arrives with the
    // class of the other one.
    vi.resetModules();
    const other = await import("@/server/auth/oidc");
    expect(other.OidcRateLimitedError).not.toBe(OidcRateLimitedError);
    state.begin = () => Promise.reject(new other.OidcRateLimitedError(60));
    const response = await send({ next: "/w/huerto" });
    expect(response.status).toBe(303);
    // The limit's notice, not that of "the provider does not respond".
    expect(response.headers.get("location")).toBe(
      "https://bi.ejemplo.test/login?error=oidc_rate_limited&next=%2Fw%2Fhuerto",
    );
    expect(state.cookies).toEqual([]);
    // And what is not that rejection still is not.
    const lookalike = { name: "OidcRateLimitedError", retryAfterSeconds: 60 };
    for (const value of [new Error("x"), lookalike, null, undefined]) {
      expect(value instanceof OidcRateLimitedError).toBe(false);
    }
  });
});

describe("empezar a volver a identificarse con el proveedor (ADR 0117)", () => {
  beforeEach(() => {
    state.configured = true;
    state.secure = false;
    state.begin = async () => ({ redirectTo: TARGET, flowCookie: "flujo-sellado" });
    state.beginCalls.length = 0;
    state.beginOptions.length = 0;
    state.cookies.length = 0;
    state.session = { user: { id: "persona-1" }, session: { id: "sesion-1" } };
    state.sessionReads = 0;
    state.addressConfig = { CLIENT_IP_HEADER: undefined, TRUSTED_PROXIES: [] };
  });

  it("sella en el flujo a la persona y la sesión de quien llega, y manda al proveedor", async () => {
    const response = await send({ purpose: "reauth", next: "/w/huerto" });
    expect(response.status).toBe(200);
    expect(response.headers.get("refresh")).toBe(`0;url=${TARGET}`);
    expect(state.beginOptions).toEqual([
      {
        reauth: { userId: "persona-1", sessionId: "sesion-1", returnTo: "/w/huerto" },
        request: expect.objectContaining({ address: null }),
      },
    ]);
    expect(state.cookies.map((c) => c.value)).toEqual(["flujo-sellado"]);
  });

  it("vuelve a la pantalla que lo pidió (ADR 0317): a la cuenta si no la dice, y nunca afuera", async () => {
    await send({ purpose: "reauth" });
    await send({ purpose: "reauth", next: "https://otro.ejemplo.test/robo" });
    expect(state.beginOptions).toMatchObject([
      { reauth: { returnTo: "/account" } },
      { reauth: { returnTo: "/" } },
    ]);
  });

  it("si no se puede empezar, vuelve a la pantalla que lo pidió con el aviso (ADR 0317)", async () => {
    const next = "/w/huerto/settings/agents";
    for (const error of [new OidcRateLimitedError(60), new Error("el proveedor no contesta")]) {
      state.begin = () => Promise.reject(error);
      const response = await send({ purpose: "reauth", next });
      expect(response.headers.get("location")).toBe(`https://bi.ejemplo.test${next}?reauth=failed`);
    }
    state.session = null;
    const response = await send({ purpose: "reauth", next });
    expect(response.headers.get("location")).toBe(
      `https://bi.ejemplo.test/login?next=${encodeURIComponent(next)}`,
    );
    expect(state.cookies).toEqual([]);
  });

  it("sin sesión no empieza nada: manda a entrar y después a la cuenta", async () => {
    state.session = null;
    const response = await send({ purpose: "reauth" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://bi.ejemplo.test/login?next=%2Faccount");
    expect(state.beginCalls).toEqual([]);
    expect(state.cookies).toEqual([]);
  });

  it("pasado el tope de inicios, vuelve a la cuenta con su aviso y sin cookie (ADR 0133)", async () => {
    state.begin = () => Promise.reject(new OidcRateLimitedError(60));
    const response = await send({ purpose: "reauth" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://bi.ejemplo.test/account?reauth=failed");
    expect(state.cookies).toEqual([]);
  });

  it("si el proveedor no responde, vuelve a la cuenta con su aviso y sin cookie", async () => {
    state.begin = () => Promise.reject(new Error("el proveedor no contesta"));
    const response = await send({ purpose: "reauth" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://bi.ejemplo.test/account?reauth=failed");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(state.cookies).toEqual([]);
  });
});
