/**
 * El punto de entrada de tareas responde sin copia en toda salida: bien, sin el secreto y con un
 * error (SR-05, ADR 0058). Lo que hace cada tarea se prueba en `server/tick.test.ts`; aquí solo se
 * cambia `handleTick` por uno que responde lo que pide cada prueba.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TickOutcome } from "@/server/tick";

const tick = vi.hoisted(() => ({
  next: (): Promise<TickOutcome> => Promise.reject(new Error("sin respuesta preparada")),
}));

vi.mock("@/server/tick", () => ({ handleTick: () => tick.next() }));
vi.mock("@/server/config", () => ({
  getConfig: () => ({ LOG_LEVEL: "error", TICK_SECRET: "s", QUERY_RUN_RETENTION_DAYS: 30 }),
}));
vi.mock("@/server/db", () => ({ getDb: () => ({}) }));
vi.mock("@/server/platform", () => ({ getCache: () => ({}), getFileStore: () => ({}) }));
vi.mock("@/server/query-run-deps", () => ({ getQueryJobDeps: () => ({}) }));
vi.mock("@/server/secrets", () => ({ getSecretBox: () => ({}) }));

const { POST } = await import("./route");

function call() {
  return POST(new Request("http://localhost/api/internal/tick", { method: "POST" }));
}

describe("punto de entrada de tareas", () => {
  beforeEach(() => {
    tick.next = () => Promise.reject(new Error("sin respuesta preparada"));
  });

  it("con el secreto: 200 sin copia", async () => {
    tick.next = async () => ({
      status: 200,
      result: { started: 0, succeeded: 0, failed: 0, abandoned: 0 },
    });
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sin el secreto: 401 sin copia", async () => {
    tick.next = async () => ({ status: 401 });
    const response = await call();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("si algo falla: 500 sin copia", async () => {
    tick.next = () => Promise.reject(new Error("falló la base"));
    const response = await call();
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
