/**
 * Tests of the sign-in with an identity provider, against a real database and a made-up provider
 * that runs on the machine itself. They show the task's condition: one signs in with the provider
 * and the account is left linked to the same user by verified email.
 */
import { createHash } from "node:crypto";
import { createLogger } from "@mixto/core";
import { account, authThrottle, countAttempt, type Database, session, user } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, eq, like, notLike, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeOwnSessions,
  identificationOptions,
  listOwnSessions,
  markIdentified,
} from "./account";
import { type AuthConfig, createAuth, sessionCookieName } from "./auth";
import { createFlowBox } from "./flow-box";
import { createOidc, OIDC_FLOW_TTL_MS, type Oidc, type OidcOutcome, oidcProviderId } from "./oidc";
import {
  type CallbackResult,
  finishOidcCallback,
  LINK_PATH,
  oidcCookieNames,
  REAUTH_FAILED_PATH,
} from "./oidc-http";
import { ACCOUNT_PATH } from "./paths";
import {
  EMAIL_THROTTLE,
  type OidcCallbackLimits,
  type OidcLimits,
  REAUTH_WINDOW_MS,
  SESSION_PROOF_THROTTLE,
} from "./policy";
import { createSecurityLog, type RequestInfo } from "./security-log";
import { type AuthService, createAuthService } from "./service";
import {
  type FakePerson,
  type FakeProvider,
  startFakeOidcProvider,
} from "./testing/fake-oidc-provider";
import { sessionProofKey } from "./throttle";
import { createUserWithPassword } from "./users";

// These tests count attempts and cross sessions: they run the same scrypt with a small cost (see
// `./testing/cheap-password-hash`). Other files test the app's cost.
vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

const APP_URL = "http://localhost:3000";
const AUTH_CONFIG: AuthConfig = {
  APP_URL,
  AUTH_SECRET: "s".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
};
const PASSWORD = "una clave bien larga 1";
const NAMES = oidcCookieNames(false);

let t: TestDatabase;
let db: Database;
let service: AuthService;
let provider: FakeProvider;
let oidc: Oidc;
/** Clock of the sign-in with a provider. The tests move it forward. */
let offset = 0;
const logLines: string[] = [];
/** Caps so high none of these tests touches them; the limit ones build their own. */
const ROOMY_LIMITS: OidcLimits = {
  perFlow: 1000,
  perAddress: 1000,
  global: 10_000,
  startPerAddress: 1000,
};
/** How long a failure of the provider description is kept in these tests. */
const DISCOVERY_RETRY_MS = 30_000;
const NO_REQUEST: RequestInfo = {};
const logger = createLogger({ level: "debug", sink: (line) => logLines.push(line) });

function buildOidc(
  from: FakeProvider,
  overrides: { authSecret?: string; issuer?: string } = {},
): Oidc {
  return createOidc({
    db,
    settings: {
      issuer: overrides.issuer ?? from.issuer,
      clientId: from.clientId,
      clientSecret: from.clientSecret,
      name: null,
      scopes: "openid email profile",
    },
    appUrl: APP_URL,
    flowBox: createFlowBox(overrides.authSecret ?? AUTH_CONFIG.AUTH_SECRET),
    logger,
    limits: ROOMY_LIMITS,
    trackAddress: false,
    discoveryRetryMs: DISCOVERY_RETRY_MS,
    securityLog: createSecurityLog({ logger, timers: false }),
    now: () => new Date(Date.now() + offset),
  });
}

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  service = createAuthService(createAuth({ db, config: AUTH_CONFIG, logger }), db);
  provider = await startFakeOidcProvider();
  oidc = buildOidc(provider);
});
afterAll(async () => {
  await provider.close();
  await t.drop();
});
beforeEach(async () => {
  offset = 0;
  logLines.length = 0;
  provider.reset();
  await db.delete(authThrottle);
});

let counter = 0;
/** A person of the app, with their password. Their email is left unchecked, as in F0. */
async function newPerson(options: { emailVerified?: boolean } = {}) {
  counter += 1;
  return createUserWithPassword(db, {
    email: `persona${counter}@example.test`,
    name: `Persona ${counter}`,
    password: PASSWORD,
    ...(options.emailVerified === undefined ? {} : { emailVerified: options.emailVerified }),
  });
}

/** The same person seen from the provider, with the email verified unless said otherwise. */
function atProvider(email: string, overrides: Partial<FakePerson> = {}): FakePerson {
  counter += 1;
  return {
    sub: `sub-${counter}`,
    email,
    emailVerified: true,
    name: "Nombre Inventado",
    ...overrides,
  };
}

/**
 * The whole walkthrough: the app sends to the provider, the person signs in there and returns to
 * the app.
 */
async function arrive(
  person: FakePerson,
  options: { next?: string; with?: Oidc; from?: FakeProvider } = {},
): Promise<OidcOutcome> {
  const started = await (options.with ?? oidc).begin(options.next ?? "/");
  const back = (options.from ?? provider).authorize(started.redirectTo, person);
  return (options.with ?? oidc).complete({
    params: back.searchParams,
    flowCookie: started.flowCookie,
    request: NO_REQUEST,
  });
}

const accountsOf = (userId: string) =>
  db
    .select()
    .from(account)
    .where(and(eq(account.userId, userId), like(account.providerId, "oidc:%")));
const sessionsOf = (userId: string) => db.select().from(session).where(eq(session.userId, userId));
const userRow = async (userId: string) =>
  (await db.select().from(user).where(eq(user.id, userId)))[0];
/** What the browser would send after a response of the library. */
function cookiesAfter(setCookies: string[]): Headers {
  const pairs = setCookies
    .map((line) => line.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="));
  return new Headers(pairs.length > 0 ? { cookie: pairs.join("; ") } : {});
}

/** The return from the provider, as the app route serves it. */
function callback(started: { flowCookie: string }, back: URL, secure = false) {
  return finishOidcCallback(
    { oidc, service, secure },
    {
      params: back.searchParams,
      flowCookie: started.flowCookie,
      headers: new Headers(),
      address: null,
    },
  );
}

const passCookie = (result: CallbackResult, name: string) =>
  result.cookies.find((cookie) => cookie.name === name);

/** The session token the cookie carries, without the signature. */
function tokenOfCookies(cookies: Headers): string {
  const name = sessionCookieName(false);
  const pair = (cookies.get("cookie") ?? "").split("; ").find((p) => p.startsWith(`${name}=`));
  const value = decodeURIComponent(pair?.slice(name.length + 1) ?? "");
  const token = value.split(".")[0];
  if (!token) throw new Error("no session cookie");
  return token;
}

describe("lo que se le pide al proveedor", () => {
  it("manda a la persona con código, PKCE, state y nonce, y la ruta de vuelta de la app", async () => {
    const started = await oidc.begin("/w/demo");
    const url = new URL(started.redirectTo);
    expect(url.origin).toBe(provider.issuer);
    expect(url.pathname).toBe("/authorize");
    const q = url.searchParams;
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe(provider.clientId);
    expect(q.get("redirect_uri")).toBe(`${APP_URL}/api/auth/oidc/callback`);
    expect(q.get("scope")).toBe("openid email profile");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("state")).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(q.get("nonce")).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(started.redirectTo).not.toContain(provider.clientSecret);
  });

  it("cada flujo lleva sus propios valores y la cookie no los deja leer", async () => {
    const [a, b] = await Promise.all([oidc.begin("/"), oidc.begin("/")]);
    const qa = new URL(a.redirectTo).searchParams;
    const qb = new URL(b.redirectTo).searchParams;
    for (const name of ["state", "nonce", "code_challenge"]) {
      expect(qa.get(name)).not.toBe(qb.get(name));
    }
    expect(a.flowCookie).toMatch(/^mxs1\.auth\./);
    expect(a.flowCookie).not.toContain(qa.get("state"));
    expect(a.flowCookie).not.toContain(qa.get("nonce"));
  });

  it("al canjear el código se presenta con su secreto y manda el verificador de PKCE", async () => {
    const person = await newPerson({ emailVerified: true });
    await arrive(atProvider(person.email));
    expect(provider.tokenRequests).toHaveLength(1);
    const [request] = provider.tokenRequests;
    expect(request).toMatchObject({ authMethod: "basic", clientIdOk: true, secretOk: true });
    expect(request?.params.grant_type).toBe("authorization_code");
    expect(request?.params.code_verifier).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(request?.params.redirect_uri).toBe(`${APP_URL}/api/auth/oidc/callback`);
  });

  it("si el proveedor solo acepta el secreto en el cuerpo, se lo manda así", async () => {
    const other = await startFakeOidcProvider({ authMethods: ["client_secret_post"] });
    try {
      const person = await newPerson({ emailVerified: true });
      const outcome = await arrive(atProvider(person.email), {
        with: buildOidc(other),
        from: other,
      });
      expect(outcome.kind).toBe("signed_in");
      expect(other.tokenRequests[0]).toMatchObject({ authMethod: "post", secretOk: true });
    } finally {
      await other.close();
    }
  });

  it("la descripción del proveedor se lee una vez y se vuelve a leer pasada una hora", async () => {
    const before = provider.discoveryReads();
    await oidc.begin("/");
    await oidc.begin("/");
    expect(provider.discoveryReads()).toBe(before);
    offset = 61 * 60_000;
    await oidc.begin("/");
    expect(provider.discoveryReads()).toBe(before + 1);
  });
});

/* Helpers of the return limit (ADR 0125). */
const MINUTE = 60_000;
let securityLines: Record<string, unknown>[] = [];

/** A sign-in with small caps and its security log in view. */
function limited(limits: OidcCallbackLimits): Oidc {
  securityLines = [];
  const securityLogger = createLogger({
    level: "debug",
    sink: (line) => securityLines.push(JSON.parse(line) as Record<string, unknown>),
  });
  return createOidc({
    db,
    settings: {
      issuer: provider.issuer,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret,
      name: null,
      scopes: "openid email profile",
    },
    appUrl: APP_URL,
    flowBox: createFlowBox(AUTH_CONFIG.AUTH_SECRET),
    logger,
    limits: { ...limits, startPerAddress: ROOMY_LIMITS.startPerAddress },
    trackAddress: false,
    discoveryRetryMs: DISCOVERY_RETRY_MS,
    securityLog: createSecurityLog({ logger: securityLogger, timers: false }),
    now: () => new Date(Date.now() + offset),
  });
}

/** A return that reaches the provider and ends rejected: nobody has an account with that email. */
async function failedReturn(using: Oidc, address: string | null = null): Promise<OidcOutcome> {
  const started = await using.begin("/");
  const back = provider.authorize(started.redirectTo, atProvider("nadie@example.test"));
  return using.complete({
    params: back.searchParams,
    flowCookie: started.flowCookie,
    request: { address },
  });
}

async function successfulReturn(using: Oidc, address: string | null = null) {
  const person = await newPerson({ emailVerified: true });
  const started = await using.begin("/");
  const back = provider.authorize(started.redirectTo, atProvider(person.email));
  return using.complete({
    params: back.searchParams,
    flowCookie: started.flowCookie,
    request: { address },
  });
}

describe("entrar con el proveedor", () => {
  it("la condición de la tarea: se entra y la cuenta queda enlazada al mismo usuario por correo verificado", async () => {
    const person = await newPerson();
    const identity = atProvider(person.email);

    // First time. The app never checked the email of this account: it asks for the password once.
    const started = await oidc.begin("/w/demo/settings/members");
    const back = provider.authorize(started.redirectTo, identity);
    const first = await callback(started, back);
    expect(first.location).toBe(LINK_PATH);
    expect(await accountsOf(person.id)).toHaveLength(0);
    expect(await sessionsOf(person.id)).toHaveLength(0);
    const linkCookie = passCookie(first, NAMES.link)?.value;
    expect(await oidc.readPendingLink(linkCookie)).toEqual({
      email: person.email,
      next: "/w/demo/settings/members",
    });

    const confirmed = await oidc.confirmLink(
      { linkCookie, password: PASSWORD },
      service,
      new Headers(),
    );
    expect(confirmed.result).toEqual({
      ok: true,
      userId: person.id,
      next: "/w/demo/settings/members",
    });
    const current = await service.getSession(
      cookiesAfter(confirmed.responseHeaders.getSetCookie()),
    );
    expect(current?.user.id).toBe(person.id);

    // It was left linked to the same user, and the email now counts as checked.
    const linked = await accountsOf(person.id);
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({
      providerId: oidcProviderId(provider.issuer),
      accountId: identity.sub,
      userId: person.id,
    });
    expect((await userRow(person.id))?.emailVerified).toBe(true);
    expect(await db.select().from(user).where(eq(user.email, person.email))).toHaveLength(1);

    // From the second time on they sign in directly with the provider, without a password.
    const again = await oidc.begin("/w/demo");
    const backAgain = provider.authorize(again.redirectTo, identity);
    const second = await callback(again, backAgain);
    expect(second.location).toBe("/w/demo");
    const entered = await service.getSession(cookiesAfter(second.sessionCookies));
    expect(entered?.user).toMatchObject({ id: person.id, email: person.email });
    expect(await accountsOf(person.id)).toHaveLength(1);
  });

  it("con el correo ya comprobado en la app, la primera entrada enlaza y entra sin pedir nada", async () => {
    const person = await newPerson({ emailVerified: true });
    const identity = atProvider(person.email);
    const outcome = await arrive(identity, { next: "/w/demo" });
    expect(outcome).toEqual({
      kind: "signed_in",
      userId: person.id,
      next: "/w/demo",
      linked: true,
    });
    expect(await accountsOf(person.id)).toHaveLength(1);
    expect(await arrive(identity)).toMatchObject({ kind: "signed_in", linked: false });
    expect(await accountsOf(person.id)).toHaveLength(1);
  });

  it("el correo se compara sin mayúsculas ni espacios", async () => {
    const person = await newPerson({ emailVerified: true });
    const outcome = await arrive(atProvider(`  ${person.email.toUpperCase()} `));
    expect(outcome).toMatchObject({ kind: "signed_in", userId: person.id });
  });

  it("si el token no trae el correo, se le pide al proveedor", async () => {
    const other = await startFakeOidcProvider({ emailOnlyInUserInfo: true });
    try {
      const person = await newPerson({ emailVerified: true });
      const outcome = await arrive(atProvider(person.email), {
        with: buildOidc(other),
        from: other,
      });
      expect(outcome).toMatchObject({ kind: "signed_in", userId: person.id, linked: true });
    } finally {
      await other.close();
    }
  });

  it("no se guardan los tokens del proveedor", async () => {
    const person = await newPerson({ emailVerified: true });
    const identity = atProvider(person.email);
    await arrive(identity);
    await arrive(identity);
    const [row] = await accountsOf(person.id);
    expect(row).toMatchObject({
      accessToken: null,
      refreshToken: null,
      idToken: null,
      password: null,
      scope: null,
    });
  });

  it("la vuelta deja la sesión abierta, borra la cookie del flujo y lleva a la ruta pedida", async () => {
    const person = await newPerson({ emailVerified: true });
    const started = await oidc.begin("/w/demo?tab=1");
    const back = provider.authorize(started.redirectTo, atProvider(person.email));
    const result = await callback(started, back);
    expect(result.location).toBe("/w/demo?tab=1");
    expect(passCookie(result, NAMES.flow)).toMatchObject({
      value: "",
      attributes: { maxAge: 0, expires: new Date(0) },
    });
    expect(result.sessionCookies.join("\n")).toMatch(/mixto\.session_token=/);
    expect((await service.getSession(cookiesAfter(result.sessionCookies)))?.user.id).toBe(
      person.id,
    );
    expect(await sessionsOf(person.id)).toHaveLength(1);
  });

  it("una ruta de vuelta que apunta fuera de la app se cambia por el inicio", async () => {
    const person = await newPerson({ emailVerified: true });
    for (const next of ["https://otro.example/x", "//otro.example", "/\\otro.example"]) {
      expect(await arrive(atProvider(person.email), { next })).toMatchObject({ next: "/" });
    }
  });

  it("por https las cookies de paso llevan el prefijo y la marca de seguras", async () => {
    const names = oidcCookieNames(true);
    expect(names.flow).toBe("__Host-mixto.oidc_flow");
    const result = await finishOidcCallback(
      { oidc, service, secure: true },
      {
        params: new URLSearchParams(),
        flowCookie: undefined,
        headers: new Headers(),
        address: null,
      },
    );
    expect(result.cookies.map((cookie) => cookie.name)).toEqual([names.flow, names.link]);
    for (const cookie of result.cookies) {
      expect(cookie.attributes).toEqual({
        httpOnly: true,
        sameSite: "lax",
        secure: true,
        path: "/",
        maxAge: 0,
        expires: new Date(0),
      });
    }
  });

  it("las cookies de paso son solo para el servidor y duran diez minutos", async () => {
    const person = await newPerson();
    const started = await oidc.begin("/");
    const result = await callback(
      started,
      provider.authorize(started.redirectTo, atProvider(person.email)),
    );
    expect(passCookie(result, NAMES.link)?.attributes).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      path: "/",
      maxAge: 600,
    });
  });
});

describe("a quién no se deja entrar", () => {
  async function expectRejected(person: FakePerson, reason: string) {
    const outcome = await arrive(person);
    expect(outcome).toMatchObject({ kind: "rejected", reason });
    return outcome;
  }

  it("si el proveedor no declara verificado el correo, no enlaza ni entra", async () => {
    const person = await newPerson({ emailVerified: true });
    for (const emailVerified of [false, undefined, "true", 1, null]) {
      await expectRejected(atProvider(person.email, { emailVerified }), "email_unverified");
    }
    expect(await accountsOf(person.id)).toHaveLength(0);
    expect(await sessionsOf(person.id)).toHaveLength(0);
  });

  it("lo mismo si el correo verificado viene de la consulta aparte al proveedor", async () => {
    const other = await startFakeOidcProvider({ emailOnlyInUserInfo: true });
    try {
      const person = await newPerson({ emailVerified: true });
      const outcome = await arrive(atProvider(person.email, { emailVerified: false }), {
        with: buildOidc(other),
        from: other,
      });
      expect(outcome).toMatchObject({ kind: "rejected", reason: "email_unverified" });
    } finally {
      await other.close();
    }
  });

  it("si el proveedor no entrega correo, no entra", async () => {
    const identity: FakePerson = { sub: "sin-correo", emailVerified: true };
    await expectRejected(identity, "no_email");
  });

  it("un correo con una letra que en minúsculas se confunde con otra no sirve para enlazar", async () => {
    // The K letter of the kelvin sign is not the ordinary K, but in lower case they are equal: for
    // the provider it is another email, and without this care it would fall into another person's
    // account.
    counter += 1;
    const n = counter;
    const person = await createUserWithPassword(db, {
      email: `kevin${n}@example.test`,
      name: "Kevin Inventado",
      password: PASSWORD,
      emailVerified: true,
    });
    const lookalike = atProvider(`\u212Aevin${n}@example.test`);
    await expectRejected(lookalike, "email_ambiguous");
    expect(await accountsOf(person.id)).toHaveLength(0);
    expect(await sessionsOf(person.id)).toHaveLength(0);
    // With the ordinary letter the email does serve, and one with accents is looked for like any
    // other.
    expect(await arrive(atProvider(`KEVIN${n}@example.test`))).toMatchObject({
      kind: "signed_in",
      userId: person.id,
    });
    await expectRejected(atProvider(`JOSÉ${n}@example.test`), "no_account");
  });

  it("quien ya está enlazado entra aunque su correo en el proveedor pase a ser uno de esos", async () => {
    const person = await newPerson({ emailVerified: true });
    const identity = atProvider(person.email);
    await arrive(identity);
    const outcome = await arrive({ ...identity, email: "\u212Aevin@example.test" });
    expect(outcome).toMatchObject({ kind: "signed_in", userId: person.id, linked: false });
  });

  it("quien no tiene cuenta no entra, y no se le crea una", async () => {
    const before = (await db.select().from(user)).length;
    await expectRejected(atProvider("nadie@example.test"), "no_account");
    expect((await db.select().from(user)).length).toBe(before);
    expect(await db.select().from(account).where(eq(account.accountId, "nadie"))).toHaveLength(0);
  });

  it("el motivo se anota en el registro sin el correo de la persona", async () => {
    const person = await newPerson({ emailVerified: true });
    await expectRejected(atProvider(person.email, { emailVerified: false }), "email_unverified");
    const written = logLines.join("\n");
    expect(written).toContain('"msg":"auth.oidc.rejected"');
    expect(written).toContain('"reason":"email_unverified"');
    expect(written).not.toContain(person.email);
    expect(written).not.toContain(provider.clientSecret);
  });

  it("la vuelta rechazada lleva a la pantalla de entrada con su aviso, sin abrir sesión", async () => {
    const started = await oidc.begin("/w/demo");
    const back = provider.authorize(started.redirectTo, atProvider("nadie2@example.test"));
    const result = await callback(started, back);
    expect(result.location).toBe("/login?error=oidc_no_account&next=%2Fw%2Fdemo");
    expect(result.sessionCookies).toEqual([]);
    expect(result.cookies.every((cookie) => cookie.value === "")).toBe(true);
  });
});

describe("la identidad es el emisor y el sub, no el correo", () => {
  it("si el correo cambia en el proveedor, la persona sigue entrando a su misma cuenta", async () => {
    const person = await newPerson({ emailVerified: true });
    const identity = atProvider(person.email);
    await arrive(identity);
    const moved = { ...identity, email: "otro-correo@example.test", emailVerified: false };
    expect(await arrive(moved)).toMatchObject({ kind: "signed_in", userId: person.id });
    expect((await userRow(person.id))?.email).toBe(person.email);
  });

  it("si su correo en el proveedor pasa a ser el de otra cuenta, igual entra a la suya", async () => {
    const first = await newPerson({ emailVerified: true });
    const second = await newPerson({ emailVerified: true });
    const identity = atProvider(first.email);
    await arrive(identity);
    const outcome = await arrive({ ...identity, email: second.email });
    expect(outcome).toMatchObject({ kind: "signed_in", userId: first.id, linked: false });
    expect(await accountsOf(second.id)).toHaveLength(0);
  });

  it("otra identidad del mismo proveedor con el mismo correo no hereda la cuenta: pide la contraseña", async () => {
    const person = await newPerson({ emailVerified: true });
    await arrive(atProvider(person.email));
    const heir = atProvider(person.email);
    const outcome = await arrive(heir);
    expect(outcome.kind).toBe("confirm_password");
    const linked = await accountsOf(person.id);
    expect(linked.map((row) => row.accountId)).not.toContain(heir.sub);
  });

  it("y si la cuenta no tiene contraseña con la que confirmar, se rechaza", async () => {
    const person = await newPerson({ emailVerified: true });
    await arrive(atProvider(person.email));
    await db
      .delete(account)
      .where(and(eq(account.userId, person.id), eq(account.providerId, "credential")));
    expect(await arrive(atProvider(person.email))).toMatchObject({
      kind: "rejected",
      reason: "identity_conflict",
    });
    expect(await accountsOf(person.id)).toHaveLength(1);
  });

  it("el mismo sub en otro proveedor es otra identidad", async () => {
    const other = await startFakeOidcProvider();
    try {
      const owner = await newPerson({ emailVerified: true });
      const identity = atProvider(owner.email);
      await arrive(identity);
      // On the other provider, someone with the same sub and an email without an account: does not
      // sign in.
      const stranger = { ...identity, email: "extraño@example.test" };
      const outcome = await arrive(stranger, { with: buildOidc(other), from: other });
      expect(outcome).toMatchObject({ kind: "rejected", reason: "no_account" });
    } finally {
      await other.close();
    }
  });

  it("una cuenta sin contraseña y sin comprobar, que nadie pudo usar, se enlaza directo", async () => {
    counter += 1;
    const email = `sin-clave${counter}@example.test`;
    const [created] = await db.insert(user).values({ email, name: "Sin Clave" }).returning();
    if (!created) throw new Error("no se creó la persona");
    expect(await arrive(atProvider(email))).toMatchObject({
      kind: "signed_in",
      userId: created.id,
      linked: true,
    });
    expect((await userRow(created.id))?.emailVerified).toBe(true);
  });
});

describe("confirmar con la contraseña antes de enlazar", () => {
  async function pendingFor(person: { email: string }) {
    const identity = atProvider(person.email);
    const outcome = await arrive(identity, { next: "/w/demo" });
    if (outcome.kind !== "confirm_password")
      throw new Error(`se esperaba confirmar: ${outcome.kind}`);
    return { identity, linkCookie: outcome.linkCookie };
  }

  it("con la contraseña equivocada no enlaza ni entra", async () => {
    const person = await newPerson();
    const { linkCookie } = await pendingFor(person);
    const attempt = await oidc.confirmLink(
      { linkCookie, password: "no es la clave" },
      service,
      new Headers(),
    );
    expect(attempt.result).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(attempt.responseHeaders.getSetCookie()).toEqual([]);
    expect(await accountsOf(person.id)).toHaveLength(0);
    expect(await sessionsOf(person.id)).toHaveLength(0);
    expect((await userRow(person.id))?.emailVerified).toBe(false);
  });

  it("quien se quedó con la contraseña de una cuenta ajena no gana nada: la dueña del correo no la adopta", async () => {
    // Someone created the account with another person's email and a password only they know.
    const planted = await newPerson();
    // The email's owner arrives with the provider. They do not know that password: the account is
    // not linked.
    const { linkCookie } = await pendingFor(planted);
    const attempt = await oidc.confirmLink(
      { linkCookie, password: "la que ella usaría 123" },
      service,
      new Headers(),
    );
    expect(attempt.result.ok).toBe(false);
    expect(await accountsOf(planted.id)).toHaveLength(0);
  });

  it("los intentos cuentan para el mismo límite que la entrada con contraseña", async () => {
    const person = await newPerson();
    const { linkCookie } = await pendingFor(person);
    for (let i = 0; i < EMAIL_THROTTLE.maxFailures; i += 1) {
      const attempt = await oidc.confirmLink(
        { linkCookie, password: "no es la clave" },
        service,
        new Headers(),
      );
      expect(attempt.result).toEqual({ ok: false, reason: "invalid_credentials" });
    }
    const blocked = await oidc.confirmLink(
      { linkCookie, password: PASSWORD },
      service,
      new Headers(),
    );
    expect(blocked.result).toMatchObject({ ok: false, reason: "too_many_attempts" });
    expect(await accountsOf(person.id)).toHaveLength(0);
  });

  it("lo pendiente vence a los diez minutos", async () => {
    const person = await newPerson();
    const { linkCookie } = await pendingFor(person);
    offset = OIDC_FLOW_TTL_MS + 1000;
    expect(await oidc.readPendingLink(linkCookie)).toBeNull();
    const late = await oidc.confirmLink({ linkCookie, password: PASSWORD }, service, new Headers());
    expect(late.result).toEqual({ ok: false, reason: "expired" });
    expect(await accountsOf(person.id)).toHaveLength(0);
    expect(await sessionsOf(person.id)).toHaveLength(0);
  });

  it("sin nada pendiente, o con una cookie alterada o de otro uso, no hace nada", async () => {
    const person = await newPerson();
    const { linkCookie } = await pendingFor(person);
    const flow = (await oidc.begin("/")).flowCookie;
    const altered = `${linkCookie.slice(0, -2)}${linkCookie.endsWith("AA") ? "BB" : "AA"}`;
    for (const cookie of [undefined, "", "cualquier cosa", altered, flow]) {
      expect(await oidc.readPendingLink(cookie)).toBeNull();
      const attempt = await oidc.confirmLink(
        { linkCookie: cookie, password: PASSWORD },
        service,
        new Headers(),
      );
      expect(attempt.result).toEqual({ ok: false, reason: "expired" });
    }
    expect(await sessionsOf(person.id)).toHaveLength(0);
  });

  it("confirmar dos veces a la vez deja un solo enlace", async () => {
    const person = await newPerson();
    const { identity, linkCookie } = await pendingFor(person);
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        oidc.confirmLink({ linkCookie, password: PASSWORD }, service, new Headers()),
      ),
    );
    expect(results.every((r) => r.result.ok)).toBe(true);
    const linked = await accountsOf(person.id);
    expect(linked).toHaveLength(1);
    expect(linked[0]?.accountId).toBe(identity.sub);
  });

  it("si mientras tanto la identidad quedó enlazada a otra cuenta, no se enlaza de nuevo", async () => {
    const person = await newPerson();
    const other = await newPerson();
    const { identity, linkCookie } = await pendingFor(person);
    await db.insert(account).values({
      userId: other.id,
      providerId: oidcProviderId(provider.issuer),
      accountId: identity.sub,
    });
    const attempt = await oidc.confirmLink(
      { linkCookie, password: PASSWORD },
      service,
      new Headers(),
    );
    expect(attempt.result).toEqual({ ok: false, reason: "expired" });
    expect(await accountsOf(person.id)).toHaveLength(0);
    expect(await accountsOf(other.id)).toHaveLength(1);
    expect((await userRow(person.id))?.emailVerified).toBe(false);
  });

  it("si el correo pasó a ser de otra cuenta mientras tanto, no se enlaza ninguna", async () => {
    const person = await newPerson();
    const { linkCookie } = await pendingFor(person);
    // The pending account changes email and another person is left with the previous email.
    await db
      .update(user)
      .set({ email: `movida-${person.email}` })
      .where(eq(user.id, person.id));
    const other = await createUserWithPassword(db, {
      email: person.email,
      name: "Otra Persona",
      password: PASSWORD,
    });
    const attempt = await oidc.confirmLink(
      { linkCookie, password: PASSWORD },
      service,
      new Headers(),
    );
    expect(attempt.result).toEqual({ ok: false, reason: "expired" });
    expect(await accountsOf(person.id)).toHaveLength(0);
    expect(await accountsOf(other.id)).toHaveLength(0);
    expect((await userRow(other.id))?.emailVerified).toBe(false);
  });

  it("la vuelta deja la cookie de lo pendiente sellada: no se lee el correo ni se puede armar otra", async () => {
    const person = await newPerson();
    const started = await oidc.begin("/");
    const back = provider.authorize(started.redirectTo, atProvider(person.email));
    const result = await callback(started, back);
    const linkCookie = passCookie(result, NAMES.link)?.value;
    expect(linkCookie).toMatch(/^mxs1\.auth\./);
    expect(JSON.stringify(result)).not.toContain(person.email);
    expect(result.sessionCookies).toEqual([]);
    // A cookie built with another secret does not serve.
    const forged = await buildOidc(provider, { authSecret: "x".repeat(40) }).begin("/");
    expect(await oidc.readPendingLink(forged.flowCookie)).toBeNull();
  });
});

describe("el flujo no se puede torcer", () => {
  async function completeWith(change: {
    params?: (params: URLSearchParams) => void;
    flowCookie?: (cookie: string) => string | undefined;
  }) {
    const person = await newPerson({ emailVerified: true });
    const started = await oidc.begin("/");
    const back = provider.authorize(started.redirectTo, atProvider(person.email));
    change.params?.(back.searchParams);
    const flowCookie = change.flowCookie
      ? change.flowCookie(started.flowCookie)
      : started.flowCookie;
    const outcome = await oidc.complete({
      params: back.searchParams,
      flowCookie,
      request: NO_REQUEST,
    });
    expect(await sessionsOf(person.id)).toHaveLength(0);
    expect(await accountsOf(person.id)).toHaveLength(0);
    return outcome;
  }

  it("sin la cookie del flujo no se acepta la vuelta: nadie puede meter a otro en su cuenta", async () => {
    expect(await completeWith({ flowCookie: () => undefined })).toMatchObject({
      kind: "rejected",
      reason: "flow_invalid",
    });
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("la cookie de un flujo no sirve para la respuesta de otro", async () => {
    const other = (await oidc.begin("/")).flowCookie;
    expect(await completeWith({ flowCookie: () => other })).toMatchObject({
      kind: "rejected",
      reason: "flow_invalid",
    });
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("una cookie alterada, de otro secreto o que no es una cookie de flujo se rechaza", async () => {
    const foreign = (await buildOidc(provider, { authSecret: "x".repeat(40) }).begin("/"))
      .flowCookie;
    const changes: ((cookie: string) => string)[] = [
      (cookie) => `${cookie.slice(0, -2)}${cookie.endsWith("AA") ? "BB" : "AA"}`,
      () => foreign,
      () => "mxs1.auth.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA",
      () => "",
    ];
    for (const change of changes) {
      expect(await completeWith({ flowCookie: change })).toMatchObject({
        kind: "rejected",
        reason: "flow_invalid",
      });
    }
  });

  it("un flujo vencido no se acepta", async () => {
    const person = await newPerson({ emailVerified: true });
    const started = await oidc.begin("/");
    const back = provider.authorize(started.redirectTo, atProvider(person.email));
    offset = OIDC_FLOW_TTL_MS + 1000;
    const outcome = await oidc.complete({
      params: back.searchParams,
      flowCookie: started.flowCookie,
      request: NO_REQUEST,
    });
    expect(outcome).toMatchObject({ kind: "rejected", reason: "flow_invalid" });
  });

  it("un state distinto se rechaza antes de hablar con el proveedor", async () => {
    const outcome = await completeWith({ params: (p) => p.set("state", "otro-state") });
    expect(outcome).toMatchObject({ kind: "rejected", reason: "flow_invalid" });
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("un código inventado o ya usado no entra", async () => {
    expect(await completeWith({ params: (p) => p.set("code", "inventado") })).toMatchObject({
      kind: "rejected",
      reason: "provider_error",
    });
    const person = await newPerson({ emailVerified: true });
    const started = await oidc.begin("/");
    const back = provider.authorize(started.redirectTo, atProvider(person.email));
    const input = {
      params: back.searchParams,
      flowCookie: started.flowCookie,
      request: NO_REQUEST,
    };
    expect(await oidc.complete(input)).toMatchObject({ kind: "signed_in" });
    expect(await oidc.complete(input)).toMatchObject({
      kind: "rejected",
      reason: "provider_error",
    });
  });

  it("del error que trae la vuelta solo se anota un código con forma de código", async () => {
    const stuffed = `access_denied ${"Z".repeat(3000)}\nlínea inventada`;
    await completeWith({
      params: (p) => {
        p.delete("code");
        p.set("error", stuffed);
        p.set("error_description", "texto con un correo: alguien@example.test");
      },
    });
    const written = logLines.join("\n");
    expect(written).toContain('"providerError":"other"');
    expect(written).not.toContain("ZZZZ");
    expect(written).not.toContain("alguien@example.test");
    logLines.length = 0;
    await completeWith({
      params: (p) => {
        p.delete("code");
        p.set("error", "access_denied");
      },
    });
    expect(logLines.join("\n")).toContain('"providerError":"access_denied"');
  });

  it("si la persona cancela en el proveedor, vuelve sin entrar", async () => {
    const outcome = await completeWith({
      params: (p) => {
        p.delete("code");
        p.set("error", "access_denied");
      },
    });
    expect(outcome).toMatchObject({ kind: "rejected", reason: "provider_denied" });
  });

  it("una respuesta que dice venir de otro emisor se rechaza", async () => {
    const outcome = await completeWith({
      params: (p) => p.set("iss", "https://otro.example.test"),
    });
    expect(outcome).toMatchObject({ kind: "rejected", reason: "provider_error" });
    expect(provider.tokenRequests).toHaveLength(0);
  });
});

describe("el token del proveedor se comprueba entero", () => {
  async function arriveTampered(setup: () => void) {
    const person = await newPerson({ emailVerified: true });
    setup();
    const outcome = await arrive(atProvider(person.email));
    expect(outcome).toMatchObject({ kind: "rejected", reason: "provider_error" });
    expect(await accountsOf(person.id)).toHaveLength(0);
    expect(await sessionsOf(person.id)).toHaveLength(0);
  }

  it("firmado con una llave que el proveedor no publica", async () => {
    await arriveTampered(() => {
      provider.tamper.rogueKey = true;
    });
  });

  it("emitido para otra aplicación", async () => {
    await arriveTampered(() => {
      provider.tamper.claims = (claims) => ({ ...claims, aud: "otra-aplicacion" });
    });
  });

  it("emitido por otro emisor", async () => {
    await arriveTampered(() => {
      provider.tamper.claims = (claims) => ({ ...claims, iss: "https://otro.example.test" });
    });
  });

  it("vencido", async () => {
    await arriveTampered(() => {
      const past = Math.floor(Date.now() / 1000) - 3600;
      provider.tamper.claims = (claims) => ({ ...claims, iat: past - 300, exp: past });
    });
  });

  it("con un nonce que no es el de este flujo, o sin nonce", async () => {
    await arriveTampered(() => {
      provider.tamper.claims = (claims) => ({ ...claims, nonce: "otro-nonce" });
    });
    await arriveTampered(() => {
      provider.tamper.claims = ({ nonce: _nonce, ...claims }) => claims;
    });
  });

  it("sin sub", async () => {
    await arriveTampered(() => {
      provider.tamper.claims = ({ sub: _sub, ...claims }) => claims;
    });
  });

  it("si la consulta aparte responde por otra persona, se rechaza", async () => {
    const other = await startFakeOidcProvider({ emailOnlyInUserInfo: true });
    try {
      const person = await newPerson({ emailVerified: true });
      other.tamper.userInfo = (claims) => ({ ...claims, sub: "otra-persona" });
      const outcome = await arrive(atProvider(person.email), {
        with: buildOidc(other),
        from: other,
      });
      expect(outcome).toMatchObject({ kind: "rejected", reason: "provider_error" });
      expect(await accountsOf(person.id)).toHaveLength(0);
    } finally {
      await other.close();
    }
  });

  it("si el secreto de la app no es el que el proveedor conoce, no entra y el secreto no queda en el registro", async () => {
    const person = await newPerson({ emailVerified: true });
    const wrong = createOidc({
      db,
      settings: {
        issuer: provider.issuer,
        clientId: provider.clientId,
        clientSecret: "secreto-equivocado-inventado",
        name: null,
        scopes: "openid email",
      },
      appUrl: APP_URL,
      flowBox: createFlowBox(AUTH_CONFIG.AUTH_SECRET),
      logger,
      limits: ROOMY_LIMITS,
      trackAddress: false,
      discoveryRetryMs: DISCOVERY_RETRY_MS,
      securityLog: createSecurityLog({ logger, timers: false }),
    });
    const outcome = await arrive(atProvider(person.email), { with: wrong });
    expect(outcome).toMatchObject({ kind: "rejected", reason: "provider_error" });
    expect(logLines.join("\n")).not.toContain("secreto-equivocado-inventado");
  });

  it("si el proveedor no responde, empezar la entrada falla, también en el intento siguiente", async () => {
    // That the next does not ask again while the kept failure lasts is counted by
    // `oidc-start-limit.test.ts`, in reads to a provider that answers badly.
    const gone = await startFakeOidcProvider();
    const unreachable = buildOidc(gone);
    await gone.close();
    await expect(unreachable.begin("/")).rejects.toThrow();
    await expect(unreachable.begin("/")).rejects.toThrow();
  });
});

describe("la sesión que traía la cookie deja de valer al entrar con el proveedor (SA-12, ADR 0112)", () => {
  /** Signs in with the password and returns that browser's cookies. */
  async function signedInBrowser(email: string): Promise<Headers> {
    const signedIn = await service.signIn({ email, password: PASSWORD }, new Headers());
    const cookies = cookiesAfter(signedIn.responseHeaders.getSetCookie());
    expect(await service.getSession(cookies)).not.toBeNull();
    return cookies;
  }

  it("volver del proveedor la cierra, y la nueva entra", async () => {
    const person = await newPerson({ emailVerified: true });
    const previous = await signedInBrowser(person.email);
    const started = await oidc.begin("/");
    const back = provider.authorize(started.redirectTo, atProvider(person.email));
    const result = await finishOidcCallback(
      { oidc, service, secure: false },
      {
        params: back.searchParams,
        flowCookie: started.flowCookie,
        headers: previous,
        address: null,
      },
    );

    expect(await service.getSession(previous)).toBeNull();
    expect((await service.getSession(cookiesAfter(result.sessionCookies)))?.user.id).toBe(
      person.id,
    );
    expect(await sessionsOf(person.id)).toHaveLength(1);
  });

  it("confirmar el enlace con la contraseña también la cierra; mientras no se confirma, sigue", async () => {
    const person = await newPerson();
    const previous = await signedInBrowser(person.email);
    const started = await oidc.begin("/");
    const back = provider.authorize(started.redirectTo, atProvider(person.email));
    const first = await finishOidcCallback(
      { oidc, service, secure: false },
      {
        params: back.searchParams,
        flowCookie: started.flowCookie,
        headers: previous,
        address: null,
      },
    );
    expect(first.location).toBe(LINK_PATH);
    // They have not signed in yet: the previous session continues.
    expect(await service.getSession(previous)).not.toBeNull();

    const confirmed = await oidc.confirmLink(
      { linkCookie: passCookie(first, NAMES.link)?.value, password: PASSWORD },
      service,
      previous,
    );
    expect(confirmed.result).toMatchObject({ ok: true, userId: person.id });
    expect(await service.getSession(previous)).toBeNull();
    expect(
      (await service.getSession(cookiesAfter(confirmed.responseHeaders.getSetCookie())))?.user.id,
    ).toBe(person.id);
    expect(await sessionsOf(person.id)).toHaveLength(1);
  });
});

describe("volver a identificarse con el proveedor (SA-15, ADR 0117)", () => {
  /** A person of the app already linked with their provider identity, which is returned. */
  async function linkedPerson() {
    const person = await newPerson({ emailVerified: true });
    const identity = atProvider(person.email);
    expect(await arrive(identity)).toMatchObject({ kind: "signed_in", linked: true });
    return { ...person, identity };
  }

  /** Signs in with the password and returns that browser's cookies and its session number. */
  async function browserOf(email: string) {
    const signedIn = await service.signIn({ email, password: PASSWORD }, new Headers());
    const cookies = cookiesAfter(signedIn.responseHeaders.getSetCookie());
    const current = await service.getSession(cookies);
    if (!current) throw new Error("no session after sign-in");
    return {
      cookies,
      sessionId: current.session.id,
      userId: current.user.id,
      sessionToken: tokenOfCookies(cookies),
    };
  }

  /**
   * Who asks: the person, their session and the token of the cookie they arrive with
   * (`SessionRef`).
   */
  type Who = { userId: string; sessionId: string; sessionToken: string };

  /** The same browser with the cookies the return left it: the same session, with its new token. */
  function after<T extends Who>(who: T, result: CallbackResult): T & { cookies: Headers } {
    const cookies = cookiesAfter(result.sessionCookies);
    return { ...who, cookies, sessionToken: tokenOfCookies(cookies) };
  }

  /**
   * The whole walkthrough of identifying again: session `from` asks for it, the person signs in at
   * the provider as `as` and the browser returns with the cookies `headers` (those of `from`,
   * unless said otherwise).
   */
  async function reauth(
    from: { userId: string; sessionId: string; cookies: Headers },
    as: FakePerson,
    options: {
      headers?: Headers;
      with?: Oidc;
      change?: (params: URLSearchParams) => void;
      address?: string | null;
    } = {},
  ) {
    const using = options.with ?? oidc;
    const started = await using.begin("/w/otra-parte", {
      reauth: { userId: from.userId, sessionId: from.sessionId },
    });
    const back = provider.authorize(started.redirectTo, as);
    options.change?.(back.searchParams);
    return finishOidcCallback(
      { oidc: using, service, secure: false },
      {
        params: back.searchParams,
        flowCookie: started.flowCookie,
        headers: options.headers ?? from.cookies,
        address: options.address ?? null,
      },
    );
  }

  const listOf = (who: Who) =>
    listOwnSessions(db, {
      userId: who.userId,
      sessionId: who.sessionId,
      sessionToken: who.sessionToken,
    });

  /** How many seconds ago the session identified, according to the database time; null if never. */
  async function identifiedSecondsAgo(sessionId: string): Promise<number | null> {
    const [row] = await db
      .select({
        ago: sql<number | null>`extract(epoch from now() - ${session.identifiedAt})::float8`,
      })
      .from(session)
      .where(eq(session.id, sessionId));
    return row?.ago ?? null;
  }

  /** What each rejection checks: to the account with the notice, and the session as it was. */
  async function expectUnchanged(result: CallbackResult, who: Who & { cookies: Headers }) {
    expect(result.location).toBe(REAUTH_FAILED_PATH);
    expect(result.sessionCookies).toEqual([]);
    expect(passCookie(result, NAMES.flow)?.value).toBe("");
    expect((await service.getSession(who.cookies))?.session.id).toBe(who.sessionId);
    expect(await identifiedSecondsAgo(who.sessionId)).toBeNull();
    expect(await listOf(who)).toEqual({ ok: false, reason: "identify_first" });
  }

  const providerNow = () => Math.floor(Date.now() / 1000);

  it("le pide al proveedor una identificación nueva; una entrada normal no la pide", async () => {
    const person = await linkedPerson();
    expect(provider.authorizations.at(-1)).toEqual({ prompt: null, maxAge: null });
    const here = await browserOf(person.email);
    await reauth(here, person.identity);
    expect(provider.authorizations.at(-1)).toEqual({ prompt: "login", maxAge: "0" });
  });

  it("la condición de la tarea: la vuelta marca la misma sesión, le da token nuevo y no abre otra", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    const copied = new Headers(here.cookies);
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });

    const result = await reauth(here, person.identity);
    // It returns to the account, not to the route asked.
    expect(result.location).toBe(ACCOUNT_PATH);
    expect(passCookie(result, NAMES.flow)?.value).toBe("");
    const fresh = cookiesAfter(result.sessionCookies);
    expect((await service.getSession(fresh))?.session.id).toBe(here.sessionId);
    // The previous cookie, or a copy of it, no longer opens anything.
    expect(await service.getSession(copied)).toBeNull();
    expect(await sessionsOf(person.id)).toHaveLength(1);
    // The database set the mark just now, and now it sees the list.
    const ago = await identifiedSecondsAgo(here.sessionId);
    expect(ago).toBeGreaterThanOrEqual(0);
    expect(ago).toBeLessThan(60);
    // The new cookie sees the list. A request that arrives with the previous token, does not.
    expect(await listOf(after(here, result))).toMatchObject({ ok: true });
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
    const line = logLines.find((l) => l.includes("auth.reidentified"));
    expect(line).toContain('"by":"provider"');
    expect(logLines.join("\n")).not.toContain(tokenOfCookies(fresh));
  });

  it("goes back to the screen that asked for it, and only to one of this app (ADR 0317)", async () => {
    const person = await linkedPerson();
    const { identity } = person;
    const from = async (returnTo: string, as = identity) => {
      const here = await browserOf(person.email);
      const started = await oidc.begin("/w/otra-parte", {
        reauth: { userId: here.userId, sessionId: here.sessionId, returnTo },
      });
      const { searchParams } = provider.authorize(started.redirectTo, as);
      const { flowCookie } = started;
      const result = await finishOidcCallback(
        { oidc, service, secure: false },
        { params: searchParams, flowCookie, headers: here.cookies, address: null },
      );
      return result.location;
    };
    const screen = "/w/huerto/settings/agents#agents-connect";
    expect(await from(screen)).toBe(screen);
    expect(await from(screen, (await linkedPerson()).identity)).toBe(
      "/w/huerto/settings/agents?reauth=failed#agents-connect",
    );
    for (const outside of ["https://otro.example/x", "//otro.example", "/\\otro.example"]) {
      expect(await from(outside)).toBe("/");
    }
  });

  it("entrar con el proveedor no cuenta como volver a identificarse", async () => {
    const person = await linkedPerson();
    const started = await oidc.begin("/");
    const back = provider.authorize(started.redirectTo, person.identity);
    const result = await callback(started, back);
    const enteredCookies = cookiesAfter(result.sessionCookies);
    const entered = await service.getSession(enteredCookies);
    if (!entered) throw new Error("no session after the provider");
    // Even if the provider has just identified them: it is a sign-in, not a proof from the session.
    expect(await identifiedSecondsAgo(entered.session.id)).toBeNull();
    expect(
      await listOf({
        userId: person.id,
        sessionId: entered.session.id,
        sessionToken: tokenOfCookies(enteredCookies),
      }),
    ).toEqual({ ok: false, reason: "identify_first" });
  });

  it("la marca descuenta lo que el proveedor dice que pasó desde que la persona se identificó", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    // A provider that does not respect the request delivers the session the person had 5 minutes
    // ago.
    provider.tamper.ignoreReauth = true;
    const result = await reauth(here, { ...person.identity, authenticatedAt: providerNow() - 300 });
    expect(result.location).toBe(ACCOUNT_PATH);
    const ago = await identifiedSecondsAgo(here.sessionId);
    // The window shortens by the same: they have some five minutes left, not ten.
    expect(ago).toBeGreaterThanOrEqual(300);
    expect(ago).toBeLessThan(360);
  });

  it("una identificación de hace más de diez minutos no sirve", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    provider.tamper.ignoreReauth = true;
    const stale = providerNow() - REAUTH_WINDOW_MS / 1000 - 5;
    await expectUnchanged(await reauth(here, { ...person.identity, authenticatedAt: stale }), here);
    expect(logLines.join("\n")).toContain('"reason":"reauth_stale"');
  });

  it("la edad se corta en diez minutos justos: 600 s sirve y 601 s no", async () => {
    expect(REAUTH_WINDOW_MS).toBe(600_000);
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    // The age is `iat − auth_time`, both from the same token: it is fixed there, without depending
    // on the clock.
    provider.tamper.claims = (claims) => ({ ...claims, auth_time: Number(claims.iat) - 601 });
    await expectUnchanged(await reauth(here, person.identity), here);
    expect(logLines.join("\n")).toContain('"reason":"reauth_stale"');
    provider.tamper.claims = (claims) => ({ ...claims, auth_time: Number(claims.iat) - 600 });
    expect((await reauth(here, person.identity)).location).toBe(ACCOUNT_PATH);
    // The mark discounts those ten minutes: it is born already at the edge of the deadline.
    expect(await identifiedSecondsAgo(here.sessionId)).toBeGreaterThanOrEqual(600);
  });

  it("si el token no demuestra cuándo se identificó la persona, no marca nada", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    type Claims = Record<string, unknown>;
    const cases: { change: (claims: Claims) => Claims; reason: string }[] = [
      // Without `auth_time`: the app looks at it.
      { change: ({ auth_time: _gone, ...rest }) => rest, reason: "reauth_unproven" },
      // With an `auth_time` later than the token issue: the app looks at it.
      {
        change: (claims) => ({ ...claims, auth_time: Number(claims.iat) + 60 }),
        reason: "reauth_unproven",
      },
      // With an `auth_time` that is not a number: the library rejects it first.
      {
        change: (claims) => ({ ...claims, auth_time: String(claims.iat) }),
        reason: "provider_error",
      },
    ];
    for (const { change, reason } of cases) {
      provider.tamper.claims = change;
      logLines.length = 0;
      await expectUnchanged(await reauth(here, person.identity), here);
      const rejections = logLines.filter((l) => l.includes("auth.oidc.rejected"));
      expect(rejections).toHaveLength(1);
      expect(rejections[0]).toContain(`"reason":"${reason}"`);
    }
  });

  it("otra persona del proveedor, o una identidad sin enlazar, no identifica a nadie y no enlaza nada", async () => {
    const person = await linkedPerson();
    const other = await linkedPerson();
    const here = await browserOf(person.email);
    await expectUnchanged(await reauth(here, other.identity), here);
    // A new provider identity, with the person's email verified there.
    const unlinked = atProvider(person.email);
    await expectUnchanged(await reauth(here, unlinked), here);
    expect((await accountsOf(person.id)).map((a) => a.accountId)).toEqual([person.identity.sub]);
    expect((await accountsOf(other.id)).map((a) => a.accountId)).toEqual([other.identity.sub]);
    expect(logLines.filter((l) => l.includes('"reason":"reauth_other_person"'))).toHaveLength(2);
  });

  it("el mismo sub en otro emisor no es la identidad de la persona: no la identifica", async () => {
    // The person has linked an identity of an earlier provider, with a certain sub...
    const person = await newPerson({ emailVerified: true });
    const sub = `sub-compartido-${person.id}`;
    await db.insert(account).values({
      userId: person.id,
      providerId: oidcProviderId("https://emisor-anterior.ejemplo.test"),
      accountId: sub,
    });
    const here = await browserOf(person.email);
    // ...and on today's provider that same sub belongs to another person.
    const sameSub = atProvider("otra.persona@example.test", { sub });
    await expectUnchanged(await reauth(here, sameSub), here);
    expect(logLines.join("\n")).toContain('"reason":"reauth_other_person"');
  });

  it("si la sesión estrenó token mientras la vuelta estaba en curso, la vuelta no marca ni estrena otro", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    const started = await oidc.begin("/", {
      reauth: { userId: here.userId, sessionId: here.sessionId },
    });
    const back = provider.authorize(started.redirectTo, person.identity);
    const outcome = await oidc.complete({
      params: back.searchParams,
      flowCookie: started.flowCookie,
      request: NO_REQUEST,
    });
    if (outcome.kind !== "reidentified") throw new Error(`unexpected ${outcome.kind}`);
    // The return already read the session with the previous cookie. Between that read and the mark,
    // the session debuts a token elsewhere (another identification, five minutes ago according to
    // its proof).
    const winner = await markIdentified(db, { ...here, ageSeconds: 300 });
    if (winner === null) throw new Error("the session was not marked");
    logLines.length = 0;
    let issuedCookies = 0;
    const marked = await oidc.reidentify(outcome, {
      session: { id: here.sessionId, token: here.sessionToken },
      issueCookie: async () => {
        issuedCookies += 1;
      },
    });
    expect(marked).toBe(false);
    expect(issuedCookies).toBe(0);
    expect(logLines.join("\n")).toContain('"reason":"reauth_session_changed"');
    // The session stayed as the winner left it: its token and its mark, untouched.
    const [row] = await db
      .select({ token: session.token })
      .from(session)
      .where(eq(session.id, here.sessionId));
    expect(row?.token).toBe(winner);
    expect(await identifiedSecondsAgo(here.sessionId)).toBeGreaterThanOrEqual(300);
    expect(await listOf(here)).toEqual({ ok: false, reason: "identify_first" });
  });

  it("si marcar falla, la vuelta no marca: lo anota sin ningún token y la sesión queda como estaba", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    const started = await oidc.begin("/", {
      reauth: { userId: here.userId, sessionId: here.sessionId },
    });
    const back = provider.authorize(started.redirectTo, person.identity);
    const outcome = await oidc.complete({
      params: back.searchParams,
      flowCookie: started.flowCookie,
      request: NO_REQUEST,
    });
    if (outcome.kind !== "reidentified") throw new Error(`unexpected ${outcome.kind}`);
    logLines.length = 0;
    // An age that is not a number makes the mark fail before touching the session.
    const marked = await oidc.reidentify(
      { ...outcome, ageSeconds: Number.NaN },
      {
        session: { id: here.sessionId, token: here.sessionToken },
        issueCookie: async () => {
          throw new Error("no cookie should be issued");
        },
      },
    );
    expect(marked).toBe(false);
    expect(logLines.filter((l) => l.includes("auth.reidentify_failed"))).toHaveLength(1);
    expect(logLines.join("\n")).not.toContain(here.sessionToken);
    expect((await service.getSession(here.cookies))?.session.id).toBe(here.sessionId);
    expect(await identifiedSecondsAgo(here.sessionId)).toBeNull();
  });

  it("si el navegador ya no trae la sesión que lo pidió, no marca ninguna", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    const other = await browserOf(person.email);
    // Returns with the cookie of another session of the same person.
    expect((await reauth(here, person.identity, { headers: other.cookies })).location).toBe(
      REAUTH_FAILED_PATH,
    );
    // Returns without a session.
    expect((await reauth(here, person.identity, { headers: new Headers() })).location).toBe(
      REAUTH_FAILED_PATH,
    );
    for (const who of [here, other]) {
      expect(await identifiedSecondsAgo(who.sessionId)).toBeNull();
      expect(await service.getSession(who.cookies)).not.toBeNull();
    }
    // The session was closed while the person was at the provider.
    const started = await oidc.begin("/", {
      reauth: { userId: here.userId, sessionId: here.sessionId },
    });
    const back = provider.authorize(started.redirectTo, person.identity);
    await db.delete(session).where(eq(session.id, here.sessionId));
    const closed = await finishOidcCallback(
      { oidc, service, secure: false },
      {
        params: back.searchParams,
        flowCookie: started.flowCookie,
        headers: here.cookies,
        address: null,
      },
    );
    expect(closed).toMatchObject({ location: REAUTH_FAILED_PATH, sessionCookies: [] });
    expect(logLines.filter((l) => l.includes('"reason":"reauth_session_changed"'))).toHaveLength(3);
  });

  it("si la persona cancela en el proveedor, vuelve a su cuenta con el aviso", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    const result = await reauth(here, person.identity, {
      change: (params) => {
        params.delete("code");
        params.set("error", "access_denied");
      },
    });
    await expectUnchanged(result, here);
  });

  it("una cookie de flujo sin el pedido de identificarse es una entrada normal", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    const started = await oidc.begin(ACCOUNT_PATH);
    const back = provider.authorize(started.redirectTo, person.identity);
    const result = await finishOidcCallback(
      { oidc, service, secure: false },
      {
        params: back.searchParams,
        flowCookie: started.flowCookie,
        headers: here.cookies,
        address: null,
      },
    );
    // It signs in (and closes the session it brought, SA-12), but the new one is not identified.
    const entered = await service.getSession(cookiesAfter(result.sessionCookies));
    if (!entered) throw new Error("no session after the provider");
    expect(entered.session.id).not.toBe(here.sessionId);
    expect(await identifiedSecondsAgo(entered.session.id)).toBeNull();
  });

  it("el veredicto no cambia con el reloj del proveedor ni con el de la app corridos", async () => {
    const person = await linkedPerson();
    // The provider two hours ahead, or behind by less than its token lives (behind more, the library
    // rejects the token as expired before looking at anything: it fails closed). The app, run two
    // hours the other way. The age comes only from the provider clock and the mark, from the
    // database.
    const clocks = [
      { provider: 2 * 60 * 60, app: -2 * 60 * 60 },
      { provider: -4 * 60, app: 2 * 60 * 60 },
    ];
    for (const skew of clocks) {
      provider.tamper.clockSkewSeconds = skew.provider;
      offset = skew.app * 1000;
      const here = await browserOf(person.email);
      expect((await reauth(here, person.identity)).location).toBe(ACCOUNT_PATH);
      const ago = await identifiedSecondsAgo(here.sessionId);
      expect(ago).toBeGreaterThanOrEqual(0);
      expect(ago).toBeLessThan(60);

      // With the same clocks, an identification from eleven minutes ago by the provider does not
      // serve.
      provider.tamper.ignoreReauth = true;
      const later = await browserOf(person.email);
      const stale = providerNow() + skew.provider - REAUTH_WINDOW_MS / 1000 - 60;
      logLines.length = 0;
      await expectUnchanged(
        await reauth(later, { ...person.identity, authenticatedAt: stale }),
        later,
      );
      expect(logLines.join("\n")).toContain('"reason":"reauth_stale"');
      delete provider.tamper.ignoreReauth;
    }
  });

  it("quien tiene contraseña y la olvidó se identifica con el proveedor y cierra sus sesiones", async () => {
    const person = await linkedPerson();
    const lost = await browserOf(person.email);
    const here = await browserOf(person.email);
    expect(await identificationOptions(db, person.id, [{ issuer: provider.issuer }])).toEqual({
      password: true,
      providers: [{ issuer: provider.issuer }],
    });
    const result = await reauth(here, person.identity);
    expect(result.location).toBe(ACCOUNT_PATH);
    const now = after(here, result);
    expect(
      await closeOwnSessions(
        { db, logger },
        {
          userId: now.userId,
          sessionId: now.sessionId,
          sessionToken: now.sessionToken,
          only: lost.sessionId,
          address: null,
        },
      ),
    ).toEqual({ ok: true, closed: 1 });
    expect(await service.getSession(lost.cookies)).toBeNull();
    // No password was tried: there are no password attempts counted. (The table also keeps the
    // windows of the return limit, with the `w:` prefix: ADR 0125.)
    expect(await db.select().from(authThrottle).where(notLike(authThrottle.key, "w:%"))).toEqual(
      [],
    );
  });

  it("vale la identidad enlazada con el emisor que publica el proveedor, aunque la instalación lo escriba distinto", async () => {
    const person = await linkedPerson();
    // The provider publishes its issuer without the trailing slash; the installation wrote it with
    // it. The identity was saved with the published one, and it is with that that the return is
    // compared.
    expect(provider.issuer.endsWith("/")).toBe(false);
    expect((await accountsOf(person.id))[0]?.providerId).toBe(oidcProviderId(provider.issuer));
    const withSlash = buildOidc(provider, { issuer: `${provider.issuer}/` });
    const here = await browserOf(person.email);
    expect((await reauth(here, person.identity, { with: withSlash })).location).toBe(ACCOUNT_PATH);
  });

  it("los caminos que muestra la cuenta no le preguntan nada al proveedor", async () => {
    const person = await linkedPerson();
    const plain = await newPerson();
    const reads = provider.discoveryReads();
    // With the provider down or hung the screen is drawn the same: it does not wait for it.
    expect(await identificationOptions(db, person.id, [{ issuer: provider.issuer }])).toEqual({
      password: true,
      providers: [{ issuer: provider.issuer }],
    });
    expect(await identificationOptions(db, plain.id, [{ issuer: provider.issuer }])).toEqual({
      password: true,
      providers: [],
    });
    // Without a provider in the installation, the saved identity does not offer that path.
    expect(await identificationOptions(db, person.id, [])).toEqual({
      password: true,
      providers: [],
    });
    expect(provider.discoveryReads()).toBe(reads);
  });

  it("con el contador de contraseñas de la sesión agotado, el proveedor igual la identifica", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    // Someone with a copy of the cookie spent this session's ten attempts.
    for (let i = 0; i < SESSION_PROOF_THROTTLE.maxFailures; i += 1) {
      await countAttempt(db, sessionProofKey(here.sessionId), SESSION_PROOF_THROTTLE, new Date());
    }
    expect(
      (await countAttempt(db, sessionProofKey(here.sessionId), SESSION_PROOF_THROTTLE, new Date()))
        .blocked,
    ).toBe(true);
    // Returning from the provider tries no password: it does not look at that counter.
    const result = await reauth(here, person.identity);
    expect(result.location).toBe(ACCOUNT_PATH);
    expect(await listOf(after(here, result))).toMatchObject({ ok: true });
  });

  it("volver a identificarse bien no gasta el cupo de la dirección ni el de todos (ADR 0125)", async () => {
    const using = limited({ perFlow: 3, perAddress: 1, global: 2 });
    const person = await linkedPerson();
    for (let i = 0; i < 5; i += 1) {
      const here = await browserOf(person.email);
      const result = await reauth(here, person.identity, { with: using, address: "198.51.100.20" });
      expect(result.location).toBe(ACCOUNT_PATH);
    }
    // Five good returns from the same address: its only failure still fits.
    expect(await failedReturn(using, "198.51.100.20")).toMatchObject({ reason: "no_account" });
    expect(await failedReturn(using, "198.51.100.20")).toMatchObject({
      kind: "rejected",
      reason: "rate_limited",
    });
  });

  it("si no se puede poner la cookie nueva, la marca queda y la cookie de antes tampoco entra", async () => {
    const person = await linkedPerson();
    const here = await browserOf(person.email);
    const started = await oidc.begin("/", {
      reauth: { userId: here.userId, sessionId: here.sessionId },
    });
    const back = provider.authorize(started.redirectTo, person.identity);
    const outcome = await oidc.complete({
      params: back.searchParams,
      flowCookie: started.flowCookie,
      request: NO_REQUEST,
    });
    if (outcome.kind !== "reidentified") throw new Error(`unexpected ${outcome.kind}`);
    const marked = await oidc.reidentify(outcome, {
      session: { id: here.sessionId, token: here.sessionToken },
      issueCookie: async () => {
        throw new Error("the response is already gone");
      },
    });
    expect(marked).toBe(true);
    expect(await service.getSession(here.cookies)).toBeNull();
    expect(await identifiedSecondsAgo(here.sessionId)).not.toBeNull();
    expect(logLines.join("\n")).toContain("auth.rotated_session_cookie_failed");
  });
});

describe("el límite de vueltas del proveedor (ADR 0125)", () => {
  const rateLimited = { kind: "rejected", reason: "rate_limited" };
  const eventLines = (name: string) => securityLines.filter((line) => line.msg === name);

  it("la misma cookie de flujo sirve hasta su tope; la siguiente no llega al proveedor", async () => {
    const using = limited({ perFlow: 2, perAddress: 50, global: 100 });
    const person = await newPerson({ emailVerified: true });
    const started = await using.begin("/");
    const back = provider.authorize(started.redirectTo, atProvider(person.email));
    const input = {
      params: back.searchParams,
      flowCookie: started.flowCookie,
      request: { address: null },
    };
    expect(await using.complete(input)).toMatchObject({ kind: "signed_in" });
    expect(await using.complete(input)).toMatchObject({
      kind: "rejected",
      reason: "provider_error",
    });
    expect(provider.tokenRequests).toHaveLength(2);
    for (let i = 0; i < 5; i += 1) expect(await using.complete(input)).toMatchObject(rateLimited);
    expect(provider.tokenRequests).toHaveLength(2);
  });

  it("una dirección pasa su tope de vueltas fallidas y deja de llegar al proveedor; otra sigue", async () => {
    const using = limited({ perFlow: 3, perAddress: 2, global: 100 });
    expect(await failedReturn(using, "198.51.100.7")).toMatchObject({ reason: "no_account" });
    expect(await failedReturn(using, "198.51.100.7")).toMatchObject({ reason: "no_account" });
    expect(provider.tokenRequests).toHaveLength(2);
    expect(await failedReturn(using, "198.51.100.7")).toMatchObject(rateLimited);
    expect(await failedReturn(using, "198.51.100.7")).toMatchObject(rateLimited);
    expect(provider.tokenRequests).toHaveLength(2);
    // Another address, and a return without an address, do not suffer for it.
    expect(await failedReturn(using, "198.51.100.8")).toMatchObject({ reason: "no_account" });
    expect(await failedReturn(using, null)).toMatchObject({ reason: "no_account" });
    expect(provider.tokenRequests).toHaveLength(4);
    expect(eventLines("request.rate_limited")).toEqual([
      expect.objectContaining({ scope: "oidc_callback", by: "address" }),
    ]);
  });

  it("lo que llega a la vez desde una dirección no pasa de su tope", async () => {
    const using = limited({ perFlow: 3, perAddress: 5, global: 100 });
    const flows = [];
    for (let i = 0; i < 20; i += 1) {
      const started = await using.begin("/");
      const back = provider.authorize(started.redirectTo, atProvider("nadie@example.test"));
      flows.push({ params: back.searchParams, flowCookie: started.flowCookie });
    }
    const outcomes = await Promise.all(
      flows.map((flow) => using.complete({ ...flow, request: { address: "198.51.100.9" } })),
    );
    expect(
      outcomes.filter((o) => o.kind === "rejected" && o.reason === "rate_limited"),
    ).toHaveLength(15);
    expect(provider.tokenRequests).toHaveLength(5);
  });

  it("el tope de todos se agota entre varias direcciones, y el evento dice que fue el global", async () => {
    const using = limited({ perFlow: 3, perAddress: 2, global: 3 });
    await failedReturn(using, "198.51.100.1");
    await failedReturn(using, "198.51.100.1");
    await failedReturn(using, "198.51.100.2");
    expect(provider.tokenRequests).toHaveLength(3);
    // A new address, without spending anything: the everyone key is already full.
    expect(await failedReturn(using, "198.51.100.3")).toMatchObject(rateLimited);
    expect(await failedReturn(using, null)).toMatchObject(rateLimited);
    expect(provider.tokenRequests).toHaveLength(3);
    expect(eventLines("request.rate_limited_shared")).toEqual([
      expect.objectContaining({ scope: "oidc_callback", by: "global" }),
    ]);
    // The address rejected by the global one did not spend its own: on closing the window it gets
    // in whole.
    offset = 16 * MINUTE;
    expect(await failedReturn(using, "198.51.100.3")).toMatchObject({ reason: "no_account" });
    expect(await failedReturn(using, "198.51.100.3")).toMatchObject({ reason: "no_account" });
  });

  it("una entrada buena no gasta el cupo de la dirección ni el de todos", async () => {
    const using = limited({ perFlow: 3, perAddress: 2, global: 3 });
    for (let i = 0; i < 8; i += 1) {
      expect(await successfulReturn(using, "198.51.100.4")).toMatchObject({ kind: "signed_in" });
    }
    // Eight sign-ins from the same address: its two failures still fit.
    expect(await failedReturn(using, "198.51.100.4")).toMatchObject({ reason: "no_account" });
    expect(await failedReturn(using, "198.51.100.4")).toMatchObject({ reason: "no_account" });
    expect(await failedReturn(using, "198.51.100.4")).toMatchObject(rateLimited);
    expect(provider.tokenRequests).toHaveLength(10);
  });

  it("sin dirección quedan la cookie de flujo y la de todos, y no se crea llave de dirección", async () => {
    const using = limited({ perFlow: 3, perAddress: 2, global: 3 });
    for (let i = 0; i < 3; i += 1) await failedReturn(using, null);
    expect(await failedReturn(using, null)).toMatchObject(rateLimited);
    expect(provider.tokenRequests).toHaveLength(3);
    const keys = (await db.select().from(authThrottle)).map((row) => row.key);
    expect(keys.filter((key) => key.startsWith("w:o:a:"))).toEqual([]);
    expect(keys).toContain("w:o:g");
  });

  it("lo que ni siquiera llega al proveedor no gasta cupo", async () => {
    const using = limited({ perFlow: 3, perAddress: 1, global: 2 });
    const started = await using.begin("/");
    for (let i = 0; i < 10; i += 1) {
      expect(
        await using.complete({
          params: new URLSearchParams({ state: "otro-state" }),
          flowCookie: started.flowCookie,
          request: { address: "198.51.100.5" },
        }),
      ).toMatchObject({ reason: "flow_invalid" });
      expect(
        await using.complete({
          params: new URLSearchParams(),
          flowCookie: undefined,
          request: { address: "198.51.100.5" },
        }),
      ).toMatchObject({ reason: "flow_invalid" });
    }
    expect(await db.select().from(authThrottle)).toEqual([]);
    expect(await failedReturn(using, "198.51.100.5")).toMatchObject({ reason: "no_account" });
  });

  it("la persona vuelve a la pantalla de entrada con su aviso, y sin sesión ni cookie de flujo", async () => {
    const using = limited({ perFlow: 3, perAddress: 1, global: 2 });
    const run = async () => {
      const started = await using.begin("/w/espacio");
      const back = provider.authorize(started.redirectTo, atProvider("nadie@example.test"));
      return finishOidcCallback(
        { oidc: using, service, secure: false },
        {
          params: back.searchParams,
          flowCookie: started.flowCookie,
          headers: new Headers(),
          address: "198.51.100.6",
        },
      );
    };
    await run();
    const limitedResult = await run();
    expect(limitedResult.location).toBe("/login?error=oidc_rate_limited&next=%2Fw%2Fespacio");
    expect(limitedResult.sessionCookies).toEqual([]);
    expect(limitedResult.cookies.map((cookie) => cookie.value)).toEqual(["", ""]);
    expect(provider.tokenRequests).toHaveLength(1);
  });

  it("quien volvía a identificarse vuelve a su cuenta con el aviso de siempre", async () => {
    const using = limited({ perFlow: 3, perAddress: 1, global: 2 });
    const person = await newPerson({ emailVerified: true });
    await arrive(atProvider(person.email));
    await failedReturn(using, "198.51.100.10");
    const started = await using.begin("/", {
      reauth: { userId: person.id, sessionId: "una-sesion" },
    });
    const back = provider.authorize(started.redirectTo, atProvider(person.email));
    const result = await finishOidcCallback(
      { oidc: using, service, secure: false },
      {
        params: back.searchParams,
        flowCookie: started.flowCookie,
        headers: new Headers(),
        address: "198.51.100.10",
      },
    );
    expect(result.location).toBe(REAUTH_FAILED_PATH);
  });

  it("el rechazo no escribe la cookie ni su huella, y no deja la línea suelta de siempre", async () => {
    const using = limited({ perFlow: 1, perAddress: 5, global: 50 });
    const started = await using.begin("/");
    const back = provider.authorize(started.redirectTo, atProvider("nadie@example.test"));
    const input = {
      params: back.searchParams,
      flowCookie: started.flowCookie,
      request: { address: "198.51.100.11", requestId: "pet-1" },
    };
    await using.complete(input);
    logLines.length = 0;
    expect(await using.complete(input)).toMatchObject(rateLimited);
    const written = JSON.stringify(securityLines) + logLines.join("\n");
    expect(written).not.toContain(started.flowCookie);
    expect(written).not.toContain(createHash("sha256").update(started.flowCookie).digest("hex"));
    expect(logLines.join("\n")).not.toContain("auth.oidc.rejected");
    expect(eventLines("request.rate_limited")).toEqual([
      expect.objectContaining({ scope: "oidc_callback", by: "flow", requestId: "pet-1" }),
    ]);
  });

  it("al cerrar la ventana la dirección vuelve a caber", async () => {
    const using = limited({ perFlow: 3, perAddress: 1, global: 50 });
    await failedReturn(using, "198.51.100.12");
    expect(await failedReturn(using, "198.51.100.12")).toMatchObject(rateLimited);
    offset = 16 * MINUTE;
    expect(await failedReturn(using, "198.51.100.12")).toMatchObject({ reason: "no_account" });
  });
});
