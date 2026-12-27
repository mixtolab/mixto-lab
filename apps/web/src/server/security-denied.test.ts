/**
 * Los permisos negados llegan al registro de seguridad por su único punto, venga el 403 de una ruta
 * de la API, de una acción del servidor o de una pantalla (SR-07, ADR 0122). Sin base de datos:
 * la sesión, el acceso y las cabeceras de la petición son de mentira. Los datos son inventados.
 */
import { AppError, createLogger } from "@mixto/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Line = Record<string, unknown>;
const lines: Line[] = [];
const raw: string[] = [];
const state = vi.hoisted(() => ({
  requestHeaders: new Headers(),
  securityLog: null as null | import("./auth/security-log").SecurityLog,
}));

vi.mock("./config", () => ({
  getConfig: () => ({
    LOG_LEVEL: "info",
    CLIENT_IP_HEADER: "x-forwarded-for",
    TRUSTED_PROXIES: [],
  }),
}));
vi.mock("./auth", () => ({ getSession: async () => ({ user: { id: "persona-1" } }) }));
vi.mock("./access", () => ({
  findMembership: async (slug: string) =>
    slug === "bodega"
      ? { actor: { userId: "persona-1" }, workspace: { id: "espacio-1", slug: "bodega" } }
      : null,
}));
vi.mock("next/headers", () => ({ headers: async () => state.requestHeaders }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/components/state-panel", () => ({ StatePanel: () => null }));
vi.mock("./auth/instance", () => ({
  getSecurityLog: () => {
    if (!state.securityLog) throw new Error("falta el registro de la prueba");
    return state.securityLog;
  },
  addressOfRequest: (headers: Headers) => headers.get("x-forwarded-for"),
}));

import { Forbidden } from "@/components/forbidden";
import { handleApi } from "./api";
import { registerActionDenied } from "./auth/denied";
import { SECURITY_LOG_LIMITS, SECURITY_LOG_WINDOW_MS } from "./auth/policy";
import { createSecurityLog } from "./auth/security-log";

const named = (msg: string) => lines.filter((line) => line.msg === msg);
let clock = 0;

beforeEach(() => {
  lines.length = 0;
  raw.length = 0;
  state.requestHeaders = new Headers();
  const logger = createLogger({
    level: "debug",
    sink: (line) => {
      raw.push(line);
      lines.push(JSON.parse(line) as Line);
    },
  });
  clock = new Date("2031-03-04T10:00:00Z").getTime();
  state.securityLog = createSecurityLog({ logger, now: () => new Date(clock), timers: false });
});

const denial = (action = "dataset.publish", reason = "missing_permission") =>
  new AppError("forbidden", `Not allowed: ${action} (${reason})`, { details: { action, reason } });

describe("403 de una ruta de la API", () => {
  const request = (path = "/api/w/bodega/datasets/abc/publish") =>
    new Request(`http://mixto.test${path}?token=secreto-inventado`, {
      method: "POST",
      headers: {
        "x-request-id": "req-api-0001",
        "x-forwarded-for": "198.51.100.9",
        cookie: "mixto.session_token=valor-de-sesion-inventado",
        authorization: "Bearer valor-inventado",
      },
      body: JSON.stringify({ password: "clave-inventada-123" }),
    });

  it("un 403 deja authz.denied con persona, espacio, ruta, permiso y origen", async () => {
    const response = await handleApi(request(), "bodega", async () => {
      throw denial();
    });
    expect(response.status).toBe(403);
    expect(named("authz.denied")).toEqual([
      expect.objectContaining({
        level: "warn",
        via: "api",
        userId: "persona-1",
        workspaceId: "espacio-1",
        slug: "bodega",
        action: "dataset.publish",
        reason: "missing_permission",
        httpMethod: "POST",
        route: "/api/w/bodega/datasets/abc/publish",
        requestId: "req-api-0001",
        address: "198.51.100.9",
      }),
    ]);
  });

  it("no lleva el cuerpo, la cookie, el token de la sesión ni los parámetros de la dirección", async () => {
    await handleApi(request(), "bodega", async () => {
      throw denial();
    });
    const written = raw.join("\n");
    for (const secret of [
      "clave-inventada-123",
      "valor-de-sesion-inventado",
      "valor-inventado",
      "secreto-inventado",
    ]) {
      expect(written).not.toContain(secret);
    }
  });

  it("lo que no es un 403 no deja authz.denied", async () => {
    await handleApi(request(), "bodega", async () => {
      throw new AppError("validation_failed", "no");
    });
    await handleApi(request(), "bodega", async () => {
      throw new AppError("not_found", "no");
    });
    await handleApi(request(), "otro-espacio", async () => new Response("ok"));
    expect(named("authz.denied")).toHaveLength(0);
  });

  it("el mismo error que pasa dos veces por handleApi deja una sola línea", async () => {
    const error = denial();
    const inner = () =>
      handleApi(request(), "bodega", async () => {
        throw error;
      });
    await inner();
    await inner();
    expect(named("authz.denied")).toHaveLength(1);
  });
});

describe("403 de una acción del servidor", () => {
  it("deja authz.denied con via action, la ruta de la pantalla y la persona", async () => {
    state.requestHeaders = new Headers({
      "x-request-id": "req-accion-0001",
      "x-mixto-path": "/w/bodega/settings/members",
      "x-forwarded-for": "198.51.100.10",
      cookie: "mixto.session_token=valor-de-sesion-inventado",
    });
    await registerActionDenied(denial("member.manage", "role_exceeds_actor"), {
      userId: "persona-1",
      workspaceId: "espacio-1",
      slug: "bodega",
    });
    expect(named("authz.denied")).toEqual([
      expect.objectContaining({
        via: "action",
        userId: "persona-1",
        workspaceId: "espacio-1",
        slug: "bodega",
        action: "member.manage",
        reason: "role_exceeds_actor",
        route: "/w/bodega/settings/members",
        httpMethod: "POST",
        requestId: "req-accion-0001",
        address: "198.51.100.10",
      }),
    ]);
    expect(raw.join("\n")).not.toContain("valor-de-sesion-inventado");
  });

  it("la ruta de un enlace de un solo uso sale sin su token", async () => {
    state.requestHeaders = new Headers({ "x-mixto-path": "/invite/abcDEF123tokeninventado" });
    await registerActionDenied(denial("invitation.accept", "wrong_person"), {
      userId: "persona-1",
    });
    const [line] = named("authz.denied");
    expect(line).toMatchObject({ route: "/invite/[token]" });
    expect(raw.join("\n")).not.toContain("tokeninventado");
  });

  it("un error que no es un 403 no deja nada", async () => {
    await registerActionDenied(new Error("boom"), { userId: "persona-1" });
    await registerActionDenied(new AppError("not_found", "x"), { userId: "persona-1" });
    expect(named("authz.denied")).toHaveLength(0);
  });
});

describe("la pantalla de sin permiso", () => {
  const ctx = {
    viewer: { id: "persona-1", name: "Persona", email: "persona@example.test" },
    workspace: { id: "espacio-1", slug: "bodega" },
  } as unknown as Parameters<typeof Forbidden>[0]["ctx"];

  it("al dibujarse deja authz.denied con via page, el permiso que faltó y la ruta", async () => {
    state.requestHeaders = new Headers({
      "x-request-id": "req-pagina-0001",
      "x-mixto-path": "/w/bodega/settings/audit",
      "x-forwarded-for": "198.51.100.11",
    });
    await Forbidden({ ctx, permission: "audit.view" });
    expect(named("authz.denied")).toEqual([
      expect.objectContaining({
        via: "page",
        userId: "persona-1",
        workspaceId: "espacio-1",
        slug: "bodega",
        action: "audit.view",
        reason: "missing_permission",
        route: "/w/bodega/settings/audit",
        httpMethod: "GET",
        requestId: "req-pagina-0001",
        address: "198.51.100.11",
      }),
    ]);
  });

  it("dibujada dos veces en la misma petición, una sola línea", async () => {
    state.requestHeaders = new Headers({
      "x-request-id": "req-pagina-0002",
      "x-mixto-path": "/w/bodega/settings/audit",
    });
    await Forbidden({ ctx, permission: "audit.view" });
    await Forbidden({ ctx, permission: "audit.view" });
    expect(named("authz.denied")).toHaveLength(1);
  });

  // `proxy.ts` conserva el `x-request-id` que mande quien pide: no puede ser la llave de nada.
  const sameId = () =>
    new Headers({
      "x-request-id": "req-repetido-0001",
      "x-mixto-path": "/w/bodega/settings/audit",
    });

  it("otra petición con el mismo x-request-id deja su propia línea, con su persona", async () => {
    const other = {
      viewer: { id: "persona-2", name: "Otra", email: "otra@example.test" },
      workspace: { id: "espacio-1", slug: "bodega" },
    } as unknown as Parameters<typeof Forbidden>[0]["ctx"];
    state.requestHeaders = sameId();
    await Forbidden({ ctx, permission: "audit.view" });
    state.requestHeaders = sameId();
    await Forbidden({ ctx: other, permission: "audit.view" });
    expect(named("authz.denied").map((line) => line.userId)).toEqual(["persona-1", "persona-2"]);
  });

  it("quien repite el mismo x-request-id no se esconde: cada petición se anota o queda contada", async () => {
    const requests = 25;
    for (let i = 0; i < requests; i += 1) {
      state.requestHeaders = sameId();
      await Forbidden({ ctx, permission: "audit.view" });
    }
    const written = named("authz.denied").length;
    expect(written).toBe(SECURITY_LOG_LIMITS["authz.denied"].perSubject);
    expect(named("security_log.limited")).toEqual([
      expect.objectContaining({ event: "authz.denied", cause: "subject" }),
    ]);
    clock += SECURITY_LOG_WINDOW_MS + 1;
    state.securityLog?.flush();
    expect(named("security_log.summary")).toEqual([
      expect.objectContaining({ event: "authz.denied", written, suppressed: requests - written }),
    ]);
  });
});
