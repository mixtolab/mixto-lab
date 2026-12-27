/**
 * Alguien sin cuenta no frena la entrada con el proveedor y el inicio del flujo tiene su
 * límite, ADR 0133. Contra una base real y el proveedor inventado de la propia máquina; lo
 * que importa se cuenta en llamadas al proveedor y en llaves de `auth_throttle`, no en tiempo.
 *
 * - La llave de todos (`o:g`) cuenta solo las vueltas que llegan al proveedor.
 * - Un código inventado con el `iss` del proveedor sí llega: ese lo acota la dirección, y el inicio
 *   del flujo por dirección.
 * - Un fallo al leer la descripción del proveedor se guarda un rato.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createLogger, loadConfig } from "@mixto/core";
import { authThrottle, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clientAddress } from "./address";
import { createFlowBox } from "./flow-box";
import { createOidc, type Oidc, type OidcOutcome, OidcRateLimitedError } from "./oidc";
import type { OidcLimits } from "./policy";
import { oidcLimitsFrom, UNRESOLVED_ADDRESS } from "./rate-limit";
import { createSecurityLog, type RequestInfo } from "./security-log";
import {
  type FakePerson,
  type FakeProvider,
  startFakeOidcProvider,
} from "./testing/fake-oidc-provider";
import { createUserWithPassword } from "./users";

// Las cuentas de prueba nacen con contraseña: con el costo chico (ver `./testing/cheap-password-hash`).
vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

const APP_URL = "http://localhost:3000";
const MINUTE = 60_000;
const DISCOVERY_RETRY_MS = 30_000;

/** Los topes de fábrica, de la configuración sin ajustes: la reproducción del issue corre con ellos. */
const FACTORY: OidcLimits = oidcLimitsFrom(
  loadConfig({
    DATABASE_URL: "postgres://app:app@localhost:5432/app",
    APP_URL,
    AUTH_SECRET: "a".repeat(32),
    TICK_SECRET: "b".repeat(32),
    MASTER_KEY: "k1:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
    FILES_DIR: "/var/lib/app/files",
  }),
);

let t: TestDatabase;
let db: Database;
let provider: FakeProvider;
let offset = 0;
let securityLines: Record<string, unknown>[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
  provider = await startFakeOidcProvider();
});
afterAll(async () => {
  await provider.close();
  await t.drop();
});
beforeEach(async () => {
  offset = 0;
  securityLines = [];
  provider.reset();
  await db.delete(authThrottle);
});

function buildOidc(
  options: { limits?: OidcLimits; trackAddress?: boolean; issuer?: string } = {},
): Oidc {
  const logger = createLogger({
    level: "debug",
    sink: (line) => securityLines.push(JSON.parse(line) as Record<string, unknown>),
  });
  return createOidc({
    db,
    settings: {
      issuer: options.issuer ?? provider.issuer,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret,
      name: null,
      scopes: "openid email profile",
    },
    appUrl: APP_URL,
    flowBox: createFlowBox("s".repeat(40)),
    logger,
    limits: options.limits ?? FACTORY,
    trackAddress: options.trackAddress ?? false,
    discoveryRetryMs: DISCOVERY_RETRY_MS,
    securityLog: createSecurityLog({ logger, timers: false }),
    now: () => new Date(Date.now() + offset),
  });
}

let counter = 0;
/** Una persona con cuenta y correo comprobado, y cómo la ve el proveedor. */
async function personWithAccount(): Promise<FakePerson> {
  counter += 1;
  const email = `persona-limite${counter}@example.test`;
  await createUserWithPassword(db, {
    email,
    name: `Persona ${counter}`,
    password: "una clave bien larga 1",
    emailVerified: true,
  });
  return { sub: `sub-limite-${counter}`, email, emailVerified: true };
}

const at = (address: string | null): RequestInfo => ({ address });

/** Una vuelta con el `state` del flujo y un código que el proveedor nunca dio. */
async function inventedReturn(
  using: Oidc,
  options: { withIss: boolean; address: string | null },
): Promise<OidcOutcome> {
  const started = await using.begin("/", { request: at(options.address) });
  const state = new URL(started.redirectTo).searchParams.get("state") ?? "";
  const params = new URLSearchParams({ state, code: `inventado-${Math.random()}` });
  if (options.withIss) params.set("iss", provider.issuer);
  return using.complete({ params, flowCookie: started.flowCookie, request: at(options.address) });
}

/** La vuelta de una persona con cuenta, con el código bueno que le dio el proveedor. */
async function goodReturn(
  using: Oidc,
  person: FakePerson,
  address: string | null,
): Promise<OidcOutcome> {
  const started = await using.begin("/", { request: at(address) });
  const back = provider.authorize(started.redirectTo, person);
  return using.complete({
    params: back.searchParams,
    flowCookie: started.flowCookie,
    request: at(address),
  });
}

const rateLimited = { kind: "rejected", reason: "rate_limited" };

describe("la llave de todos cuenta solo lo que llega al proveedor", () => {
  it("la reproducción del issue: 200 flujos con un código inventado, y la vuelta buena entra", async () => {
    expect(FACTORY).toMatchObject({ perFlow: 3, perAddress: 20, global: 200 });
    const using = buildOidc();
    for (let i = 0; i < FACTORY.global; i += 1) {
      // Lo que hizo la revisión: el `state` de cada flujo y un código inventado, sin dirección.
      expect(await inventedReturn(using, { withIss: false, address: null })).toMatchObject({
        kind: "rejected",
        reason: "provider_error",
      });
    }
    // La librería las rechazó todas antes de llamar al proveedor: ninguna gastó nada.
    expect(provider.tokenRequests).toHaveLength(0);
    expect(await db.select().from(authThrottle).where(like(authThrottle.key, "w:o:%"))).toEqual([]);
    const person = await personWithAccount();
    expect(await goodReturn(using, person, null)).toMatchObject({ kind: "signed_in" });
  });

  it("una vuelta que sí llega al proveedor y falla sigue contando contra la llave de todos", async () => {
    const using = buildOidc({ limits: { ...FACTORY, perAddress: 2, global: 3 } });
    // Con el `iss` del proveedor, la librería no tiene cómo rechazar un código inventado: lo canjea.
    for (let i = 0; i < 3; i += 1) {
      expect(
        await inventedReturn(using, { withIss: true, address: `198.51.100.${i + 1}` }),
      ).toMatchObject({ reason: "provider_error" });
    }
    expect(provider.tokenRequests).toHaveLength(3);
    // La llave de todos se llenó con lo que llegó al proveedor: una dirección nueva ya no llega.
    expect(await inventedReturn(using, { withIss: true, address: "198.51.100.9" })).toMatchObject(
      rateLimited,
    );
    expect(provider.tokenRequests).toHaveLength(3);
    expect(securityLines.filter((line) => line.msg === "request.rate_limited_shared")).toEqual([
      expect.objectContaining({ scope: "oidc_callback", by: "global" }),
    ]);
  });

  it("códigos inventados con `iss` desde una dirección: los frena su tope, y otra dirección entra", async () => {
    expect(FACTORY.startPerAddress).toBe(30);
    const using = buildOidc({ trackAddress: true });
    const outcomes: OidcOutcome[] = [];
    // El inicio deja empezar 30 flujos sin terminar por dirección; cada uno vuelve una vez.
    for (let i = 0; i < FACTORY.startPerAddress; i += 1) {
      outcomes.push(await inventedReturn(using, { withIss: true, address: "203.0.113.7" }));
    }
    expect(
      outcomes.filter((o) => o.kind === "rejected" && o.reason === "provider_error"),
    ).toHaveLength(FACTORY.perAddress);
    expect(
      outcomes.filter((o) => o.kind === "rejected" && o.reason === "rate_limited"),
    ).toHaveLength(FACTORY.startPerAddress - FACTORY.perAddress);
    // Llegaron al proveedor solo las que cabían en la dirección: la llave de todos tiene 20 de 200.
    expect(provider.tokenRequests).toHaveLength(FACTORY.perAddress);
    // Y la dirección ya no empieza más flujos.
    await expect(using.begin("/", { request: at("203.0.113.7") })).rejects.toBeInstanceOf(
      OidcRateLimitedError,
    );
    const person = await personWithAccount();
    expect(await goodReturn(using, person, "203.0.113.8")).toMatchObject({ kind: "signed_in" });
  });

  it("sin dirección, códigos inventados con `iss` sí agotan la llave de todos (lo que queda, ADR 0133)", async () => {
    // Es el caso de una instalación en modo servidor sin `CLIENT_IP_HEADER`. En serverless la
    // configuración ya no lo deja arrancar; el compose del modo servidor la pone.
    const using = buildOidc({ limits: { ...FACTORY, global: 5 } });
    for (let i = 0; i < 5; i += 1) await inventedReturn(using, { withIss: true, address: null });
    expect(provider.tokenRequests).toHaveLength(5);
    const person = await personWithAccount();
    expect(await goodReturn(using, person, null)).toMatchObject(rateLimited);
  });
});

describe("el inicio del flujo tiene su límite por dirección", () => {
  const limits: OidcLimits = { ...FACTORY, startPerAddress: 3 };
  const startKeys = async () =>
    (await db.select().from(authThrottle).where(like(authThrottle.key, "w:os:a:%"))).map(
      (row) => `${row.key}=${row.failures}`,
    );

  it("repetido desde una dirección se frena, sin cookie ni llamada al proveedor; desde otra, no", async () => {
    const using = buildOidc({ limits, trackAddress: true });
    for (let i = 0; i < 3; i += 1) await using.begin("/", { request: at("203.0.113.20") });
    const reads = provider.discoveryReads();
    await expect(using.begin("/", { request: at("203.0.113.20") })).rejects.toBeInstanceOf(
      OidcRateLimitedError,
    );
    const again = await using.begin("/", { request: at("203.0.113.20") }).catch((e: unknown) => e);
    // Espera lo que falta para que cierre la ventana de quince minutos.
    expect(again).toBeInstanceOf(OidcRateLimitedError);
    const wait = again instanceof OidcRateLimitedError ? again.retryAfterSeconds : 0;
    expect(wait).toBeGreaterThan(14 * 60);
    expect(wait).toBeLessThanOrEqual(15 * 60);
    expect(provider.discoveryReads()).toBe(reads);
    expect(await using.begin("/", { request: at("203.0.113.21") })).toMatchObject({
      flowCookie: expect.any(String),
    });
    expect(securityLines.filter((line) => line.msg === "request.rate_limited")).toEqual([
      expect.objectContaining({ scope: "oidc_start", by: "address" }),
    ]);
    // Al cerrar la ventana, la dirección vuelve a empezar.
    offset = 16 * MINUTE;
    expect(await using.begin("/", { request: at("203.0.113.20") })).toMatchObject({
      flowCookie: expect.any(String),
    });
  });

  it("una oficina detrás de una dirección: los inicios que terminan en entrada no gastan cupo", async () => {
    const using = buildOidc({ limits, trackAddress: true });
    const people = [];
    for (let i = 0; i < 4; i += 1) people.push(await personWithAccount());
    // Doce entradas buenas, el cuádruple del tope, desde la misma dirección.
    for (let round = 0; round < 3; round += 1) {
      for (const person of people) {
        expect(await goodReturn(using, person, "203.0.113.30")).toMatchObject({
          kind: "signed_in",
        });
      }
    }
    expect(await startKeys()).toEqual(["w:os:a:203.0.113.30=0"]);
    // Los tres inicios sin terminar siguen cabiendo.
    for (let i = 0; i < 3; i += 1) await using.begin("/", { request: at("203.0.113.30") });
    await expect(using.begin("/", { request: at("203.0.113.30") })).rejects.toBeInstanceOf(
      OidcRateLimitedError,
    );
  });

  it("repetir la cookie de un flujo que entró no descuenta su inicio dos veces", async () => {
    const using = buildOidc({ limits, trackAddress: true });
    const person = await personWithAccount();
    const started = await using.begin("/", { request: at("203.0.113.40") });
    await using.begin("/", { request: at("203.0.113.40") }); // uno sin terminar
    // Dos códigos buenos para el mismo pedido: la persona pasó dos veces por el proveedor.
    for (let i = 0; i < 2; i += 1) {
      const back = provider.authorize(started.redirectTo, person);
      expect(
        await using.complete({
          params: back.searchParams,
          flowCookie: started.flowCookie,
          request: at("203.0.113.40"),
        }),
      ).toMatchObject({ kind: "signed_in" });
    }
    // Queda contado el que no terminó: la segunda entrada del mismo flujo no lo borró.
    expect(await startKeys()).toEqual(["w:os:a:203.0.113.40=1"]);
    await using.begin("/", { request: at("203.0.113.40") });
    await using.begin("/", { request: at("203.0.113.40") });
    await expect(using.begin("/", { request: at("203.0.113.40") })).rejects.toBeInstanceOf(
      OidcRateLimitedError,
    );
  });

  it("la misma dirección detrás de un intermediario declarado y sin él gasta el mismo cupo", async () => {
    const using = buildOidc({ limits, trackAddress: true });
    const viaProxy = clientAddress(new Headers({ "x-forwarded-for": "203.0.113.50, 10.0.0.7" }), {
      CLIENT_IP_HEADER: "x-forwarded-for",
      TRUSTED_PROXIES: ["10.0.0.0/8"],
    });
    const direct = clientAddress(new Headers({ "x-real-ip": "203.0.113.50" }), {
      CLIENT_IP_HEADER: "x-real-ip",
      TRUSTED_PROXIES: [],
    });
    expect([viaProxy, direct]).toEqual(["203.0.113.50", "203.0.113.50"]);
    await using.begin("/", { request: at(viaProxy) });
    await using.begin("/", { request: at(direct) });
    await using.begin("/", { request: at(viaProxy) });
    await expect(using.begin("/", { request: at(direct) })).rejects.toBeInstanceOf(
      OidcRateLimitedError,
    );
    await expect(using.begin("/", { request: at(viaProxy) })).rejects.toBeInstanceOf(
      OidcRateLimitedError,
    );
    // Quien escribe la cabecera antes del intermediario declarado no se inventa otra dirección.
    const spoofed = clientAddress(
      new Headers({ "x-forwarded-for": "192.0.2.99, 203.0.113.50, 10.0.0.7" }),
      { CLIENT_IP_HEADER: "x-forwarded-for", TRUSTED_PROXIES: ["10.0.0.0/8"] },
    );
    expect(spoofed).toBe("203.0.113.50");
  });

  it("sin cabecera configurada no hay dirección en que confiar: el inicio no se cuenta", async () => {
    const using = buildOidc({ limits, trackAddress: false });
    for (let i = 0; i < 10; i += 1) await using.begin("/", { request: at(null) });
    expect(await startKeys()).toEqual([]);
  });

  it("con la cabecera configurada, las peticiones que no la traen comparten un cupo y se avisa", async () => {
    const using = buildOidc({ limits, trackAddress: true });
    for (let i = 0; i < 3; i += 1) await using.begin("/", { request: at(null) });
    await expect(using.begin("/", { request: at(null) })).rejects.toBeInstanceOf(
      OidcRateLimitedError,
    );
    expect(await startKeys()).toEqual([`w:os:a:${UNRESOLVED_ADDRESS}=4`]);
    expect(securityLines.some((line) => line.msg === "auth.address_unresolved")).toBe(true);
    // Las que traen dirección no gastan ese cupo.
    expect(await using.begin("/", { request: at("203.0.113.60") })).toMatchObject({
      flowCookie: expect.any(String),
    });
  });
});

describe("el fallo al leer la descripción del proveedor se guarda un rato", () => {
  /** Un proveedor que responde mal su descripción, y cuenta cuántas veces se la pidieron. */
  async function brokenProvider() {
    let reads = 0;
    const server = createServer((_request, response) => {
      reads += 1;
      response.writeHead(500, { "content-type": "text/plain" });
      response.end("descripción rota a propósito");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
      issuer: `http://127.0.0.1:${port}`,
      reads: () => reads,
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    };
  }

  it("mientras dura, nadie vuelve a preguntarle; pasado el rato, se pregunta una vez más", async () => {
    const broken = await brokenProvider();
    try {
      const using = buildOidc({ issuer: broken.issuer });
      for (let i = 0; i < 5; i += 1) await expect(using.begin("/")).rejects.toThrow();
      expect(broken.reads()).toBe(1);
      offset = DISCOVERY_RETRY_MS - 1000;
      await expect(using.begin("/")).rejects.toThrow();
      expect(broken.reads()).toBe(1);
      offset = DISCOVERY_RETRY_MS + 1000;
      for (let i = 0; i < 5; i += 1) await expect(using.begin("/")).rejects.toThrow();
      expect(broken.reads()).toBe(2);
    } finally {
      await broken.close();
    }
  });

  it("los inicios que fallaron por eso no gastan el cupo de la dirección", async () => {
    const broken = await brokenProvider();
    try {
      const using = buildOidc({
        issuer: broken.issuer,
        limits: { ...FACTORY, startPerAddress: 1 },
        trackAddress: true,
      });
      for (let i = 0; i < 5; i += 1) {
        const failed = await using
          .begin("/", { request: at("203.0.113.70") })
          .catch((e: unknown) => e);
        expect(failed).toBeInstanceOf(Error);
        expect(failed).not.toBeInstanceOf(OidcRateLimitedError);
      }
      const rows = await db.select().from(authThrottle).where(like(authThrottle.key, "w:os:a:%"));
      expect(rows.map((row) => row.failures)).toEqual([0]);
    } finally {
      await broken.close();
    }
  });
});
