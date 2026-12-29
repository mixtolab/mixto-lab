/**
 * The security log (SR-07, ADR 0122), without a database: its volume and secret rules. The sign-in
 * and sign-out events with the database are in `security-events.test.ts`. The data is made up.
 */
import { AppError, createLogger } from "@mixto/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SecurityLogLimit } from "./policy";
import {
  createSecurityLog,
  requestInfoFrom,
  routeForLog,
  type SecurityEventName,
} from "./security-log";

const START = new Date("2031-03-04T10:00:00Z").getTime();

type Line = Record<string, unknown>;

function build(
  options: {
    limits?: Partial<Record<SecurityEventName, SecurityLogLimit>>;
    maxSubjects?: number;
    timers?: boolean;
  } = {},
) {
  const lines: Line[] = [];
  const raw: string[] = [];
  let clock = START;
  const logger = createLogger({
    level: "debug",
    sink: (line) => {
      raw.push(line);
      lines.push(JSON.parse(line) as Line);
    },
  });
  const log = createSecurityLog({
    logger,
    now: () => new Date(clock),
    timers: options.timers ?? false,
    ...(options.maxSubjects ? { maxSubjects: options.maxSubjects } : {}),
    limits: {
      "auth.signed_in": { perSubject: 3, global: 5 },
      "auth.signed_out": { perSubject: 3, global: 5 },
      "auth.sign_in_failed": { perSubject: 3, global: 5 },
      "auth.sign_in_blocked": { perSubject: 1, global: 5 },
      "auth.address_unresolved": { perSubject: 3, global: 3 },
      "auth.library": { perSubject: 3, global: 5 },
      "authz.denied": { perSubject: 3, global: 5 },
      "request.cross_site_rejected": { perSubject: 3, global: 5 },
      "auth.agent_key_rejected": { perSubject: 3, global: 5 },
      "request.rate_limited": { perSubject: 3, global: 5 },
      "request.rate_limited_shared": { perSubject: 3, global: 5 },
      ...options.limits,
    },
  });
  return {
    log,
    lines,
    raw,
    advance: (ms: number) => {
      clock += ms;
    },
    named: (msg: string) => lines.filter((line) => line.msg === msg),
  };
}

const NO_REQUEST = {};

afterEach(() => {
  vi.useRealTimers();
});

describe("el volumen del registro de seguridad", () => {
  it("un mismo sujeto deja su cupo con detalle; lo demás se cuenta y sale en un resumen", () => {
    const { log, named, advance } = build();
    for (let i = 0; i < 10; i += 1) {
      log.signInFailed({ reason: "invalid_credentials", userId: "persona-1" }, NO_REQUEST);
    }
    expect(named("auth.sign_in_failed")).toHaveLength(3);
    // A single line warns that limiting started, however many attempts follow.
    const limited = named("security_log.limited");
    expect(limited).toHaveLength(1);
    expect(limited[0]).toMatchObject({ event: "auth.sign_in_failed", cause: "subject", limit: 3 });
    // The summary comes out on closing the window, with the exact count.
    expect(named("security_log.summary")).toHaveLength(0);
    advance(60_001);
    log.flush();
    expect(named("security_log.summary")).toEqual([
      expect.objectContaining({
        event: "auth.sign_in_failed",
        written: 3,
        suppressed: 7,
        suppressedBySubject: 7,
        suppressedByGlobal: 0,
      }),
    ]);
  });

  it("si el reloj retrocede, la ventana no queda congelada", () => {
    const { log, named, advance } = build();
    for (let i = 0; i < 6; i += 1) {
      log.signInFailed({ reason: "invalid_credentials", userId: "persona-1" }, NO_REQUEST);
    }
    advance(-3_600_000);
    log.signInFailed({ reason: "invalid_credentials", userId: "persona-1" }, NO_REQUEST);
    expect(named("security_log.summary")).toHaveLength(1);
    // And the new window writes with detail again.
    expect(named("auth.sign_in_failed")).toHaveLength(4);
  });

  it("al abrirse la ventana siguiente el sujeto vuelve a tener su cupo", () => {
    const { log, named, advance } = build();
    for (let i = 0; i < 6; i += 1) {
      log.signInFailed({ reason: "invalid_credentials", userId: "persona-1" }, NO_REQUEST);
    }
    advance(60_001);
    log.signInFailed({ reason: "invalid_credentials", userId: "persona-1" }, NO_REQUEST);
    expect(named("auth.sign_in_failed")).toHaveLength(4);
    expect(named("security_log.summary")).toHaveLength(1);
  });

  it("una rociada de sujetos distintos llena el tope global, y el intento de otra persona queda contado", () => {
    const { log, named, advance } = build();
    // A thousand different addresses, each with a single attempt.
    for (let i = 0; i < 1000; i += 1) {
      log.signInFailed(
        { reason: "invalid_credentials", userId: null },
        { address: `203.0.113.${i % 250}-${i}` },
      );
    }
    // Another person, in the same window, fails once.
    log.signInFailed({ reason: "invalid_credentials", userId: "otra-persona" }, NO_REQUEST);

    const written = named("auth.sign_in_failed");
    expect(written).toHaveLength(5);
    expect(written.some((line) => line.userId === "otra-persona")).toBe(false);

    advance(60_001);
    log.flush();
    const [summary] = named("security_log.summary");
    expect(summary).toMatchObject({
      event: "auth.sign_in_failed",
      written: 5,
      // A thousand attempts and one of another person: everything without detail is counted.
      suppressed: 996,
      suppressedByGlobal: 996,
    });
  });

  it("el tope de un evento no gasta el de los demás", () => {
    const { log, named } = build();
    for (let i = 0; i < 100; i += 1) {
      log.signInFailed({ reason: "invalid_credentials", userId: null }, { address: `a-${i}` });
    }
    log.signedIn({ userId: "persona-1", method: "password" }, NO_REQUEST);
    log.signedOut({ userId: "persona-1" }, NO_REQUEST);
    log.denied({ via: "api", userId: "persona-1" });
    expect(named("auth.signed_in")).toHaveLength(1);
    expect(named("auth.signed_out")).toHaveLength(1);
    expect(named("authz.denied")).toHaveLength(1);
  });

  it("la memoria no crece con los sujetos: pasado el máximo comparten una cubeta común", () => {
    const { log, named, advance } = build({
      maxSubjects: 4,
      limits: { "auth.sign_in_failed": { perSubject: 3, global: 1000 } },
    });
    for (let i = 0; i < 50; i += 1) {
      log.signInFailed({ reason: "invalid_credentials", userId: null }, { address: `a-${i}` });
    }
    // Four subjects with their attempt, and the common bucket with its quota of 3: 4 + 3.
    expect(named("auth.sign_in_failed")).toHaveLength(7);
    advance(60_001);
    log.flush();
    expect(named("security_log.summary")[0]).toMatchObject({ suppressed: 43 });
  });

  it("sin nadie más que lo empuje, el resumen sale solo al cerrar la ventana", () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const lines: Line[] = [];
    const log = createSecurityLog({
      logger: createLogger({ sink: (line) => lines.push(JSON.parse(line) as Line) }),
      limits: {
        "auth.signed_in": { perSubject: 1, global: 1 },
        "auth.signed_out": { perSubject: 1, global: 1 },
        "auth.sign_in_failed": { perSubject: 1, global: 1 },
        "auth.sign_in_blocked": { perSubject: 1, global: 1 },
        "auth.address_unresolved": { perSubject: 1, global: 1 },
        "auth.library": { perSubject: 1, global: 1 },
        "authz.denied": { perSubject: 1, global: 1 },
        "request.cross_site_rejected": { perSubject: 1, global: 1 },
        "auth.agent_key_rejected": { perSubject: 1, global: 1 },
        "request.rate_limited": { perSubject: 1, global: 1 },
        "request.rate_limited_shared": { perSubject: 1, global: 1 },
      },
    });
    for (let i = 0; i < 4; i += 1) log.denied({ via: "api", userId: "persona-1" });
    expect(lines.filter((line) => line.msg === "security_log.summary")).toHaveLength(0);
    vi.advanceTimersByTime(60_100);
    expect(lines.filter((line) => line.msg === "security_log.summary")).toEqual([
      expect.objectContaining({ event: "authz.denied", written: 1, suppressed: 3 }),
    ]);
  });

  it("cada intento bloqueado de la misma cuenta sale una vez por ventana, con su resumen", () => {
    const { log, named, advance } = build();
    for (let i = 0; i < 50; i += 1) {
      log.signInBlocked(
        { by: "email", until: new Date(START + 900_000), subject: "e:huella" },
        { requestId: `req-${i}` },
      );
    }
    expect(named("auth.sign_in_blocked")).toHaveLength(1);
    advance(60_001);
    log.flush();
    expect(named("security_log.summary")[0]).toMatchObject({
      event: "auth.sign_in_blocked",
      suppressed: 49,
    });
  });
});

describe("un 403 se anota una sola vez por error", () => {
  it("el mismo error que pasa por dos fronteras deja una sola línea", () => {
    const { log, named } = build();
    const error = new AppError("forbidden", "Not allowed: member.manage (missing_permission)", {
      details: { action: "member.manage", reason: "missing_permission" },
    });
    log.registerDenied(error, { via: "api", userId: "persona-1" });
    log.registerDenied(error, { via: "action", userId: "persona-1" });
    expect(named("authz.denied")).toEqual([
      expect.objectContaining({
        via: "api",
        userId: "persona-1",
        action: "member.manage",
        reason: "missing_permission",
      }),
    ]);
  });

  it("otro error, o un error que no es 403, no deja nada", () => {
    const { log, named } = build();
    log.registerDenied(new AppError("not_found", "x"), { via: "api" });
    log.registerDenied(new Error("forbidden"), { via: "api" });
    log.registerDenied("forbidden", { via: "api" });
    expect(named("authz.denied")).toHaveLength(0);
  });

  it("de un error solo salen el permiso y el motivo, y solo si tienen forma de código", () => {
    const { log, raw, named } = build();
    const error = new AppError("forbidden", "Not allowed: clave=hunter2-inventada", {
      details: { action: "clave hunter2-inventada con espacios", reason: "token=abc123inventado" },
    });
    log.registerDenied(error, { via: "api", userId: "persona-1" });
    const [line] = named("authz.denied");
    expect(line).not.toHaveProperty("action");
    expect(line).not.toHaveProperty("reason");
    expect(line).not.toHaveProperty("message");
    expect(raw.join("\n")).not.toContain("hunter2");
    expect(raw.join("\n")).not.toContain("abc123");
  });

  it("el identificador de la petición no descarta nada: lo elige quien pide", () => {
    // That a screen drawn twice in one request is noted once is taken care of by the caller, with
    // the request itself (`./denied`, tested in `security-denied.test.ts`). Here two warnings with
    // the same identifier are two lines: if not, repeating it would serve to hide.
    const { log, named } = build();
    const event = {
      via: "page" as const,
      userId: "persona-1",
      requestId: "req-1",
      route: "/w/bodega/settings",
      action: "audit.view",
    };
    log.denied(event);
    log.denied(event);
    log.denied({ ...event, userId: "persona-2" });
    expect(named("authz.denied").map((line) => line.userId)).toEqual([
      "persona-1",
      "persona-1",
      "persona-2",
    ]);
  });
});

describe("lo que escribe la librería y el aviso de dirección sin resolver", () => {
  it("cada mensaje de la librería tiene su cupo, y lo demás queda contado", () => {
    const { log, named, advance } = build();
    for (let i = 0; i < 10; i += 1) log.library("warn", "User not found", []);
    log.library("error", "Failed to read session from database", [{ code: "X1" }]);
    expect(named("auth.library").map((line) => [line.level, line.message])).toEqual([
      ["warn", "User not found"],
      ["warn", "User not found"],
      ["warn", "User not found"],
      // A repeated message does not take another's place.
      ["error", "Failed to read session from database"],
    ]);
    expect(named("auth.library")[3]).toMatchObject({ details: [{ code: "X1" }] });
    advance(60_001);
    log.flush();
    expect(named("security_log.summary")).toEqual([
      expect.objectContaining({ event: "auth.library", written: 4, suppressedBySubject: 7 }),
    ]);
  });

  it("un mensaje larguísimo no se guarda entero como llave del cupo", () => {
    const { log, named } = build({ limits: { "auth.library": { perSubject: 1, global: 5 } } });
    const prefix = "m".repeat(120);
    log.library("warn", `${prefix} uno`, []);
    log.library("warn", `${prefix} dos`, []);
    // They share a quota: the key is the start of the message, not the whole message.
    expect(named("auth.library")).toHaveLength(1);
  });

  it("el aviso de dirección sin resolver comparte un solo cupo entre todas las peticiones", () => {
    const { log, named, advance } = build();
    for (let i = 0; i < 20; i += 1) log.addressUnresolved({ requestId: `req-${i}` });
    expect(named("auth.address_unresolved")).toHaveLength(3);
    advance(60_001);
    log.flush();
    expect(named("security_log.summary")).toEqual([
      expect.objectContaining({ event: "auth.address_unresolved", written: 3, suppressed: 17 }),
    ]);
  });
});

describe("lo que nunca llega al registro", () => {
  it("la ruta no lleva parámetros ni tokens de un solo uso ni texto que no parece ruta", () => {
    expect(routeForLog("/api/w/bodega/datasets?token=secreto-inventado")).toBe(
      "/api/w/bodega/datasets",
    );
    expect(routeForLog("/invite/abcDEF123tokeninventado")).toBe("/invite/[token]");
    expect(routeForLog("/reset-password/abcDEF123tokeninventado")).toBe("/reset-password/[token]");
    expect(routeForLog("/w/bodega/datasets/clave con espacios y $ignos")).toBe(
      "/w/bodega/datasets/[x]",
    );
    expect(routeForLog(`/w/${"a".repeat(80)}`)).toBe("/w/[x]");
  });

  it("de una petición salen el identificador, la ruta, el método y la dirección, y nada más", () => {
    const request = new Request("http://mixto.test/api/w/bodega/queries/run?x=1", {
      method: "POST",
      headers: {
        "x-request-id": "req-12345678",
        cookie: "mixto.session_token=valor-inventado",
        authorization: "Bearer valor-inventado",
      },
      body: JSON.stringify({ password: "valor-inventado" }),
    });
    const info = requestInfoFrom(request, () => "198.51.100.7");
    expect(info).toEqual({
      requestId: "req-12345678",
      route: "/api/w/bodega/queries/run",
      method: "POST",
      address: "198.51.100.7",
    });
    expect(JSON.stringify(info)).not.toContain("inventado");
  });

  it("de unas cabeceras sola sale la ruta que puso el paso previo", () => {
    const info = requestInfoFrom(
      new Headers({
        "x-mixto-path": "/invite/abcDEF123tokeninventado",
        "x-request-id": "req-12345678",
      }),
    );
    expect(info).toMatchObject({ route: "/invite/[token]", requestId: "req-12345678" });
    expect(info.address).toBeNull();
  });

  it("sin dirección configurada no se anota ninguna", () => {
    const { log, named } = build();
    log.signedIn({ userId: "persona-1", method: "password" }, { address: null, route: "/login" });
    expect(named("auth.signed_in")[0]).not.toHaveProperty("address");
  });
});

describe("a write from another site", () => {
  it("does not log a line per request even with changing origins, and clips what arrives", () => {
    const lines: Record<string, unknown>[] = [];
    const log = createSecurityLog({
      logger: createLogger({ sink: (line) => lines.push(JSON.parse(line)) }),
      timers: false,
    });
    for (let i = 0; i < 500; i += 1) {
      log.crossSiteRejected({
        requestId: `r${i}`,
        method: "POST",
        path: "/api/x",
        origin: `https://other-${i}.example.test/${"a".repeat(5000)}`,
      });
    }
    const written = lines.filter((line) => line.msg === "request.cross_site_rejected");
    expect(written).toHaveLength(20);
    expect(String(written[0]?.origin)).toHaveLength(200);
  });
});
