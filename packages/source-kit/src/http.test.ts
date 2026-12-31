import { type ConnectorNetwork, SourceError } from "@mixto/connectors";
import { reusedChunkBody } from "@mixto/connectors/testing";
import { describe, expect, it } from "vitest";
import {
  assertNotEncoded,
  bodyChunks,
  declaredLength,
  errorForStatus,
  MAX_RETRIES,
  readBody,
  request,
  retryAfterMs,
} from "./http";

const URL_ = new URL("https://fuente.ejemplo.test/datos.csv");
const INIT = { method: "GET", headers: {}, userAgent: "mixto-prueba/1.0" } as const;

/** A test network that answers whatever `answer` says, and notes each request. */
function networkOf(answer: (attempt: number) => Response | Promise<Response>) {
  const seen: { url: string; init: RequestInit | undefined }[] = [];
  const network: ConnectorNetwork = {
    endpoint: async (target) => ({
      host: "203.0.113.4",
      port: target.port,
      serverName: target.host,
    }),
    fetch: async (input, init) => {
      seen.push({ url: String(input), init });
      return answer(seen.length - 1);
    },
  };
  return { network, seen };
}

function streamOf(parts: readonly Uint8Array[], cutAfter?: number): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (cutAfter !== undefined && index >= cutAfter) {
        controller.error(new Error("socket hang up"));
        return;
      }
      const part = parts[index];
      index += 1;
      if (part === undefined) controller.close();
      else controller.enqueue(part);
    },
  });
}

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<number> {
  let total = 0;
  for await (const chunk of chunks) total += chunk.byteLength;
  return total;
}

async function failure(run: () => Promise<unknown>): Promise<SourceError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof SourceError) return error;
    throw error;
  }
  throw new Error("it did not fail");
}

const bytes = (n: number) => new Uint8Array(n).fill(65);

describe("pedir por la puerta a la red", () => {
  it("nunca sigue una redirección y manda el nombre del conector", async () => {
    const { network, seen } = networkOf(
      () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }),
    );
    const response = await request(network, URL_, INIT, new AbortController().signal);
    expect(response.status).toBe(302);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.init?.redirect).toBe("manual");
    expect(new Headers(seen[0]?.init?.headers).get("user-agent")).toBe("mixto-prueba/1.0");
  });

  it("espera lo que pide la fuente, hasta tres veces", async () => {
    const { network, seen } = networkOf(
      () => new Response(null, { status: 429, headers: { "retry-after": "0" } }),
    );
    const response = await request(network, URL_, INIT, new AbortController().signal);
    expect(response.status).toBe(429);
    expect(seen).toHaveLength(MAX_RETRIES + 1);
  });

  it("un fallo de la red no repite la dirección", async () => {
    const network: ConnectorNetwork = {
      endpoint: async (target) => ({
        host: "203.0.113.4",
        port: target.port,
        serverName: target.host,
      }),
      fetch: async () => {
        throw new TypeError(`fetch failed for ${URL_.href}`);
      },
    };
    const error = await failure(() => request(network, URL_, INIT, new AbortController().signal));
    expect(error.errorClass).toBe("unavailable");
    expect(JSON.stringify(error)).not.toContain("fuente.ejemplo.test");
  });

  it("una petición cancelada termina con el motivo de quien canceló", async () => {
    const controller = new AbortController();
    const reason = new Error("cancelada");
    controller.abort(reason);
    const { network } = networkOf(() => new Response("x"));
    await expect(request(network, URL_, INIT, controller.signal)).rejects.toBe(reason);
  });
});

describe("los estados de error", () => {
  it("van a su clase", () => {
    const none = new Headers();
    expect(errorForStatus(401, none, "x").errorClass).toBe("authentication");
    expect(errorForStatus(403, none, "x").errorClass).toBe("permission");
    expect(errorForStatus(404, none, "x").errorClass).toBe("configuration");
    expect(errorForStatus(410, none, "x").errorClass).toBe("configuration");
    expect(errorForStatus(408, none, "x").errorClass).toBe("timeout");
    expect(errorForStatus(429, none, "x").errorClass).toBe("limit_exceeded");
    expect(errorForStatus(503, new Headers({ "retry-after": "5" }), "x").errorClass).toBe(
      "limit_exceeded",
    );
    expect(errorForStatus(502, none, "x").errorClass).toBe("unavailable");
    expect(errorForStatus(400, none, "x").errorClass).toBe("configuration");
  });

  it("entiende Retry-After en segundos y como fecha", () => {
    expect(retryAfterMs(new Headers({ "retry-after": "3" }))).toBe(3000);
    const now = Date.parse("2031-01-01T00:00:00Z");
    expect(retryAfterMs(new Headers({ "retry-after": "Wed, 01 Jan 2031 00:00:02 GMT" }), now)).toBe(
      2000,
    );
    expect(retryAfterMs(new Headers())).toBeNull();
  });

  it.each([
    ["fecha preferida", "Wed, 01 Jan 2031 00:00:02 GMT", 2000],
    ["fecha de RFC 850", "Wednesday, 01-Jan-31 00:00:02 GMT", 2000],
    ["fecha de asctime, que no dice su zona", "Wed Jan  1 00:00:02 2031", 2000],
    ["fecha ya pasada", "Wed, 01 Jan 2030 00:00:00 GMT", 0],
    ["cero", "0", 0],
    ["ceros delante", "007", 7000],
  ])("lee un valor válido: %s", (_form, value, expected) => {
    const now = Date.parse("2031-01-01T00:00:00Z");
    expect(retryAfterMs(new Headers({ "retry-after": value }), now)).toBe(expected);
  });

  it.each([
    ["vacío", ""],
    ["negativo", "-1"],
    ["decimal", "1.5"],
    ["con signo", "+5"],
    ["exponente", "1e3"],
    ["con unidad", "5s"],
    ["repetido", "1, 2"],
    ["texto", "soon"],
    ["fecha que no es de HTTP", "2031-01-01T00:00:02Z"],
    ["fecha imposible", "Wed, 99 Jan 2031 00:00:02 GMT"],
  ])("no entiende un Retry-After %s: un 429 espera igual y un 503 es una caída", (_form, value) => {
    const headers = new Headers({ "retry-after": value });
    expect(retryAfterMs(headers)).toBeNull();
    expect(errorForStatus(429, headers, "x").errorClass).toBe("limit_exceeded");
    expect(errorForStatus(503, headers, "x").errorClass).toBe("unavailable");
  });
});

describe("leer el cuerpo", () => {
  it("entrega los trozos y cuenta lo leído", async () => {
    const response = new Response(streamOf([bytes(3), bytes(4)]));
    expect(await collect(bodyChunks(response, 10, new AbortController().signal))).toBe(7);
  });

  it("un largo anunciado sobre el tope falla sin leer", async () => {
    const response = new Response("x".repeat(20), { headers: { "content-length": "20" } });
    expect(declaredLength(response)).toBe(20);
    const error = await failure(() =>
      collect(bodyChunks(response, 10, new AbortController().signal)),
    );
    expect(error.errorClass).toBe("limit_exceeded");
  });

  it("sin largo anunciado, pasarse del tope es un error, nunca un corte", async () => {
    const response = new Response(streamOf([bytes(6), bytes(6)]));
    const error = await failure(() =>
      collect(bodyChunks(response, 10, new AbortController().signal)),
    );
    expect(error.errorClass).toBe("limit_exceeded");
  });

  it("un cuerpo que la red corta, o que no tiene el largo que anunció, no se da por entero", async () => {
    const cut = new Response(streamOf([bytes(3), bytes(3)], 1));
    expect(
      (await failure(() => collect(bodyChunks(cut, undefined, new AbortController().signal))))
        .errorClass,
    ).toBe("unavailable");
    const short = new Response(streamOf([bytes(3)]), { headers: { "content-length": "9" } });
    expect(
      (await failure(() => collect(bodyChunks(short, undefined, new AbortController().signal))))
        .errorClass,
    ).toBe("unavailable");
  });

  it("dejar de leer suelta la respuesta", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(bytes(5));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const _chunk of bodyChunks(
      new Response(body),
      undefined,
      new AbortController().signal,
    )) {
      break;
    }
    expect(cancelled).toBe(true);
  });

  it("lee un cuerpo entero como texto, con tope", async () => {
    const { text } = await readBody(new Response("hola"), 10, new AbortController().signal);
    expect(text).toBe("hola");
    const error = await failure(() =>
      readBody(new Response("x".repeat(11)), 10, new AbortController().signal),
    );
    expect(error.errorClass).toBe("limit_exceeded");
  });

  it("rechaza un cuerpo comprimido", () => {
    expect(() =>
      assertNotEncoded(new Response("x", { headers: { "content-encoding": "gzip" } })),
    ).toThrow(SourceError);
    expect(() =>
      assertNotEncoded(new Response("x", { headers: { "content-encoding": "identity" } })),
    ).not.toThrow();
    expect(() => assertNotEncoded(new Response("x"))).not.toThrow();
  });
});

describe("juntar el cuerpo", () => {
  it("copia cada trozo al recibirlo, así unos pocos bytes por trozo no gastan de más", async () => {
    const text = '{"valores":["niño","café"]}';
    const sent = new TextEncoder().encode(text);
    const read = await readBody(
      new Response(reusedChunkBody(sent)),
      1024,
      new AbortController().signal,
    );
    expect(read).toEqual({ text, bytes: sent.byteLength });
  });
});
