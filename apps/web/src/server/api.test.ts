/**
 * Lo común de las rutas de la API: el cuerpo con su tope y el error con su forma pública. Los
 * datos son inventados.
 */
import { SourceError } from "@mixto/connectors";
import { reusedChunkBody } from "@mixto/connectors/testing";
import { AppError, isAppError } from "@mixto/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

// Estas pruebas no tocan la sesión ni la base: solo el cuerpo y los errores.
vi.mock("./config", () => ({ getConfig: () => ({ LOG_LEVEL: "info" }) }));
vi.mock("./auth", () => ({ getSession: async () => ({ user: { id: "persona-inventada" } }) }));
vi.mock("./access", () => ({
  findMembership: async () => ({ actor: { userId: "persona-inventada" }, workspace: { id: "w" } }),
}));

import { MAX_BODY_BYTES } from "@/lib/dataset-api";
import { handleApi, readBody, readBytes, withSourceDetail } from "./api";

const schema = z.strictObject({ name: z.string() });

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("http://mixto.test/api", { method: "POST", body, headers });

/** Un cuerpo que llega por partes, sin decir su tamaño. Cuenta cuántas partes se pidieron. */
function chunked(chunks: Uint8Array[]): { request: Request; pulled: () => number } {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks[pulled];
      if (next === undefined) controller.close();
      else controller.enqueue(next);
      pulled += 1;
    },
  });
  const request = new Request("http://mixto.test/api", {
    method: "POST",
    body: stream,
    // Node pide esto para un cuerpo que es un flujo.
    duplex: "half",
  } as RequestInit);
  return { request, pulled: () => pulled };
}

const rejectsWith = (reason: string) => (error: unknown) =>
  isAppError(error) && error.code === "validation_failed" && error.details.reason === reason;

describe("leer el cuerpo de una petición", () => {
  it("entrega el cuerpo validado", async () => {
    expect(await readBody(post('{"name":"Bodega"}'), schema)).toEqual({ name: "Bodega" });
  });

  it("lo que no es JSON o no calza se rechaza diciendo el campo, nunca el valor", async () => {
    await expect(readBody(post("no es json"), schema)).rejects.toSatisfy(
      rejectsWith("invalid_json"),
    );
    await expect(readBody(post(""), schema)).rejects.toSatisfy(rejectsWith("invalid_json"));
    const wrong = readBody(post('{"name":"x","clave":"valor-inventado-123"}'), schema);
    await expect(wrong).rejects.toSatisfy(rejectsWith("invalid_fields"));
    await expect(wrong).rejects.toSatisfy(
      (error: unknown) => !JSON.stringify(isAppError(error) ? error.details : "").includes("123"),
    );
  });

  it("bytes que no son texto no pasan por JSON", async () => {
    const bytes = new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]);
    await expect(readBody(post(bytes), schema)).rejects.toSatisfy(rejectsWith("invalid_json"));
  });

  it("un cuerpo que declara más del tope se rechaza sin leerlo", async () => {
    const { request, pulled } = chunked([new TextEncoder().encode('{"name":"x"}')]);
    request.headers.set("content-length", String(MAX_BODY_BYTES + 1));
    await expect(readBody(request, schema)).rejects.toSatisfy(rejectsWith("body_too_large"));
    // El flujo adelanta una parte por su cuenta al crearse; nadie pide más.
    expect(pulled()).toBeLessThanOrEqual(1);
  });

  it("un cuerpo por partes se deja de leer apenas pasa el tope", async () => {
    const part = new Uint8Array(64 * 1024).fill(0x61);
    // 64 partes de 64 KB: cuatro megas que nadie debe llegar a juntar.
    const { request, pulled } = chunked(Array.from({ length: 64 }, () => part));
    await expect(readBody(request, schema)).rejects.toSatisfy(rejectsWith("body_too_large"));
    // El tope son unas dieciséis partes: se piden unas pocas más y se corta.
    expect(pulled()).toBeLessThan(25);
  });

  it("copia cada trozo al recibirlo, así unos pocos bytes por trozo no gastan de más", async () => {
    const text = '{"name":"Bodega Ñuñoa"}';
    const sent = new TextEncoder().encode(text);
    const request = () =>
      new Request("http://mixto.test/api", {
        method: "POST",
        body: reusedChunkBody(sent),
        duplex: "half",
      } as RequestInit);
    expect(await readBytes(request(), 1024)).toEqual(sent);
    expect(await readBody(request(), schema)).toEqual({ name: "Bodega Ñuñoa" });
  });

  it("los bytes de un trozo de archivo tienen su tope: declarado de más no se lee, y por partes se corta", async () => {
    const cap = 256 * 1024;
    const part = new Uint8Array(64 * 1024).fill(0x61);
    // Justo el tope pasa entero, en el orden en que llegó.
    const exact = chunked([part, part, new Uint8Array(64 * 1024).fill(0x62), part]);
    const bytes = await readBytes(exact.request, cap);
    expect(bytes.byteLength).toBe(cap);
    expect([bytes[0], bytes[128 * 1024], bytes[cap - 1]]).toEqual([0x61, 0x62, 0x61]);
    expect((await readBytes(post(""), cap)).byteLength).toBe(0);
    // Declara más que el tope: no se lee.
    const declared = chunked([part]);
    declared.request.headers.set("content-length", String(cap + 1));
    await expect(readBytes(declared.request, cap)).rejects.toSatisfy(rejectsWith("body_too_large"));
    expect(declared.pulled()).toBeLessThanOrEqual(1);
    // No declara nada (o miente) y manda cuatro megas: se corta apenas pasa el tope.
    const endless = chunked(Array.from({ length: 64 }, () => part));
    endless.request.headers.set("content-length", "10");
    await expect(readBytes(endless.request, cap)).rejects.toSatisfy(rejectsWith("body_too_large"));
    expect(endless.pulled()).toBeLessThan(10);
  });

  it("el tope cuenta bytes, no letras", async () => {
    // Cada eñe son dos bytes: esto pasa el tope aunque las letras no lleguen.
    const text = JSON.stringify({ name: "ñ".repeat(MAX_BODY_BYTES / 2) });
    expect(text.length).toBeLessThan(MAX_BODY_BYTES);
    await expect(readBody(post(text), schema)).rejects.toSatisfy(rejectsWith("body_too_large"));
    // Justo debajo del tope pasa, con las letras enteras aunque una parte corte una por la mitad.
    const fits = JSON.stringify({ name: "ñ".repeat(1000) });
    const bytes = new TextEncoder().encode(fits);
    const { request } = chunked([bytes.slice(0, 12), bytes.slice(12)]);
    expect(await readBody(request, schema)).toEqual({ name: "ñ".repeat(1000) });
  });
});

describe("responder los errores de una ruta", () => {
  let lines: Record<string, unknown>[];
  beforeEach(() => {
    lines = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
      return true;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const call = (run: (request: Request) => Promise<Response>, request = post("{}")) =>
    handleApi(request, "espacio", () => run(request));

  it("un error de la app sale con su estado y su forma pública, y nadie lo guarda", async () => {
    const response = await call(async () => {
      throw new AppError("not_found", "Connection not found", { details: { reason: "gone" } });
    });
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      error: { code: "not_found", message: "Connection not found", details: { reason: "gone" } },
    });
    expect(lines).toEqual([]);
  });

  it("un límite que dice cuándo vuelve a caber lo dice también en la cabecera Retry-After", async () => {
    const limited = await call(async () => {
      throw new AppError("rate_limited", "Too many connection tests", {
        details: { reason: "connection_test_limit", retryAfterSeconds: 90.2 },
      });
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("91");
    // Otro error con ese dato en sus detalles, o un límite sin él, no inventa la cabecera.
    const other = await call(async () => {
      throw new AppError("conflict", "Busy", { details: { retryAfterSeconds: 30 } });
    });
    expect(other.headers.get("retry-after")).toBeNull();
    const without = await call(async () => {
      throw new AppError("rate_limited", "Busy", { details: { reason: "connection_busy" } });
    });
    expect(without.status).toBe(429);
    expect(without.headers.get("retry-after")).toBeNull();
  });

  it("un error de la app creado por otra copia del módulo conserva su estado", async () => {
    // Las pantallas y las rutas traen cada una su copia de `@mixto/core`, y comparten objetos
    // del proceso (el registro de conectores): un error de uno llega a manos de la otra.
    vi.resetModules();
    const other = await import("@mixto/core");
    expect(other.AppError).not.toBe(AppError);
    const response = await call(async () => {
      throw new other.AppError("not_found", "That connector is not installed", {
        details: { reason: "unknown_connector" },
      });
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "not_found", details: { reason: "unknown_connector" } },
    });
    expect(lines).toEqual([]);
  });

  it("lo que no es un error de la app se anota y se responde sin detalle", async () => {
    const response = await call(async () => {
      throw new Error("detalle interno inventado");
    });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("inventado");
    expect(lines.map((line) => [line.level, line.msg])).toEqual([["error", "api.failed"]]);
  });

  it("si quien pidió se fue, no se anota como una falla", async () => {
    const controller = new AbortController();
    const request = new Request("http://mixto.test/api", {
      method: "POST",
      body: "{}",
      signal: controller.signal,
    });
    const response = await call(async (given) => {
      controller.abort();
      throw given.signal.reason;
    }, request);
    expect(response.status).toBe(499);
    expect(lines.map((line) => [line.level, line.msg])).toEqual([["info", "api.cancelled"]]);
    // Un error de la app sigue saliendo como tal aunque la petición se haya cortado.
    const known = await call(async () => {
      controller.abort();
      throw new AppError("forbidden", "No");
    }, request);
    expect(known.status).toBe(403);
  });
});

describe("el detalle de la fuente en una vista previa", () => {
  it("un error de la fuente lleva lo que dijo el conector, con su código de siempre", async () => {
    const response = await withSourceDetail(async () => {
      throw new SourceError("configuration", "The file is not valid JSON", {
        sourceMessage: "line 2, column 9: invalid",
      });
    });
    expect(response.status).toBe(424);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      error: { code: "source_error", details: { errorClass: "configuration" } },
      source: { sourceMessage: "line 2, column 9: invalid" },
    });
  });

  it("cualquier otro error sigue como siempre, sin detalle", async () => {
    const other = new AppError("not_found", "Upload not found");
    await expect(
      withSourceDetail(async () => {
        throw other;
      }),
    ).rejects.toBe(other);
  });
});
