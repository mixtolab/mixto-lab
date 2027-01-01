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
  /** The providers that are on, and with which ones it was started. */
  providers: ["server"],
  begunWith: [] as string[],
  desktop: false,
  identified: true,
  anybody: true,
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
  getSignInProviders: async () =>
    (state.configured ? state.providers : []).map((id) => ({
      id,
      name: id,
      callbackPath: `/vuelta/${id}`,
      oidc: {
        begin: async (next: unknown, options: unknown) => {
          state.begunWith.push(id);
          state.beginCalls.push(next);
          state.beginOptions.push(options);
          return { state: `estado-${id}`, ...(await state.begin(next)) };
        },
      },
    })),
  usesSecureCookies: () => state.secure,
  inDesktopApp: () => state.desktop,
}));
vi.mock("@/server/auth", () => ({
  getSession: async () => {
    state.sessionReads += 1;
    return state.session;
  },
  getPresentedSession: async () =>
    state.session === null ? null : { current: state.session, token: "token-de-la-cookie" },
}));
vi.mock("@/server/auth/account", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth/account")>()),
  identifiedRecently: async () => state.identified,
}));
vi.mock("@/server/db", () => ({ getDb: () => ({}) }));
vi.mock("@/server/setup", () => ({ hasAnyUser: async () => state.anybody }));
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

describe("several providers, and what each start is for (ADR 0383)", () => {
  beforeEach(() => {
    Object.assign(state, {
      configured: true,
      secure: false,
      providers: ["server", "google", "apple"],
      desktop: false,
      identified: true,
      anybody: true,
      session: { user: { id: "persona-1" }, session: { id: "sesion-1" } },
      begin: async () => ({ redirectTo: TARGET, flowCookie: "flujo-sellado" }),
    });
    for (const list of [state.begunWith, state.beginCalls, state.beginOptions, state.cookies]) {
      list.length = 0;
    }
  });

  it("goes to the one the button says, and without saying it to the server's or the first", async () => {
    await send({ provider: "google" });
    await send();
    state.providers = ["google", "apple"];
    await send();
    expect(state.begunWith).toEqual(["google", "server", "google"]);
    expect((await send({ provider: "facebook" })).status).toBe(404);
    // One that was turned off is not changed for another.
    state.providers = ["google"];
    expect((await send({ provider: "apple" })).status).toBe(404);
  });

  it("connecting one asks for a session that identified itself again recently", async () => {
    await send({ provider: "google", purpose: "connect", next: "/w/huerto/settings/account" });
    expect(state.beginCalls).toEqual(["/w/huerto/settings/account"]);
    expect(state.beginOptions).toMatchObject([
      { purpose: { kind: "connect", userId: "persona-1", sessionId: "sesion-1" } },
    ]);
    state.identified = false;
    const stale = await send({ provider: "google", purpose: "connect" });
    expect(stale.headers.get("location")).toBe("https://bi.ejemplo.test/account");
    state.session = null;
    const out = await send({ provider: "google", purpose: "connect" });
    expect(out.headers.get("location")).toBe("https://bi.ejemplo.test/login?next=%2Faccount");
    expect(state.begunWith).toHaveLength(1);
  });

  it("an invitation goes back to its own page, and the first account only with nobody yet", async () => {
    await send({ provider: "google", purpose: "invite", token: "abc", next: "/otra" });
    expect(state.beginCalls).toEqual(["/invite/abc"]);
    expect(state.beginOptions).toMatchObject([{ purpose: { kind: "invite", token: "abc" } }]);
    for (const token of ["", "a".repeat(201)]) {
      expect((await send({ purpose: "invite", token })).status).toBe(404);
    }
    expect((await send({ purpose: "setup" })).status).toBe(404);
    state.anybody = false;
    await send({ purpose: "setup" });
    expect(state.beginCalls.at(-1)).toBe("/setup");
    // If it cannot start, each one is told where they were.
    state.begin = () => Promise.reject(new Error("no contesta"));
    const failed = await send({ provider: "google", purpose: "invite", token: "abc" });
    expect(failed.headers.get("location")).toBe(
      "https://bi.ejemplo.test/invite/abc?error=oidc_failed",
    );
  });

  it("in the desktop app the window goes to the screen that waits, and not to the provider", async () => {
    state.desktop = true;
    const response = await send({ provider: "google", next: "/w/huerto" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://bi.ejemplo.test/login/browser");
    expect(response.headers.get("refresh")).toBeNull();
    expect(state.cookies.map((c) => c.value)).toEqual(["flujo-sellado"]);
    const { readWaiting } = await import("@/server/auth/browser-handoff");
    expect(readWaiting("estado-google")).toMatchObject({
      target: TARGET,
      callback: "/vuelta/google",
      back: "/login",
    });
  });
});
