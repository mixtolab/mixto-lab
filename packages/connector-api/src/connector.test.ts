/**
 * What is particular to the API connector, beyond the conformance suite: each pagination style, the
 * request limit, the service responses and each of its failures, the credential in its header and
 * where a request can (and cannot) reach. All against the simulated service, through the real
 * network gateway.
 */
import { gzipSync } from "node:zlib";
import {
  type AnyConnector,
  assertFieldValues,
  type CommonType,
  type ConnectorContext,
  type ConnectorNetwork,
  type ConnectorSession,
  type ExecutionLimits,
  type FieldValues,
  type ResultCursor,
  type Row,
  SourceError,
  sourceErrorClass,
  toSourceErrorData,
} from "@mixto/connectors";
import { conformanceFixture } from "@mixto/connectors/conformance";
import {
  createGuardedNetwork,
  DEFAULT_NETWORK_POLICY,
  type NetworkPolicy,
  type Resolver,
} from "@mixto/connectors/network";
import { createTestContext, reusedChunkBody } from "@mixto/connectors/testing";
import { afterEach, describe, expect, it } from "vitest";
import { createApiConnector } from "./connector";
import { API_MANIFEST } from "./manifest";
import { readResource } from "./reader";
import { MAX_ANSWER_VALUES, MAX_COLUMNS } from "./records";
import { MAX_RESPONSE_BYTES, readBody, underlyingCode } from "./service";
import { type ApiConfig, resourceSettingsOf, settingsOf } from "./settings";
import {
  apiTableRead,
  SERVICE_PREFIX,
  type SimulatedService,
  type SimulatedServiceOptions,
  startSimulatedService,
} from "./testing";
import type { Handler } from "./testing/simulated-service";

const WIDE: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };
const connector: AnyConnector = createApiConnector();

const services: SimulatedService[] = [];
const sessions: ConnectorSession[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close().catch(() => undefined)));
  await Promise.all(services.splice(0).map((service) => service.close()));
});

interface RigOptions extends Partial<Omit<SimulatedServiceOptions, "tables">> {
  readonly policy?: NetworkPolicy;
  readonly resolve?: Resolver;
}

/** A simulated service, the real network gateway and all that is needed to use them. */
async function rig(options: RigOptions = {}) {
  const service = await startSimulatedService({
    tables: conformanceFixture().tables,
    ...(options.header === undefined ? {} : { header: options.header }),
    ...(options.throttleEvery === undefined ? {} : { throttleEvery: options.throttleEvery }),
    ...(options.pageDelayMs === undefined ? {} : { pageDelayMs: options.pageDelayMs }),
  });
  services.push(service);
  const network = createGuardedNetwork({
    policy: options.policy ?? DEFAULT_NETWORK_POLICY,
    timeoutMs: 5_000,
    ...(options.resolve ? { resolve: options.resolve } : {}),
  });
  const logs = createTestContext();
  const context: ConnectorContext = { signal: logs.signal, network, log: logs.log };
  const config = (changes: Record<string, string | number | boolean> = {}): FieldValues => ({
    baseUrl: service.baseUrl,
    authType: "bearer",
    token: service.tokens.reader,
    allowPlainHttp: true,
    ...changes,
  });
  const open = async (changes?: Record<string, string | number | boolean>) => {
    const session = await connector.open(config(changes), context);
    sessions.push(session);
    return session;
  };
  const targets = (prefix: string) =>
    service.log.filter((request) => request.target.startsWith(prefix));
  return { service, network, context, logs, config, open, targets };
}

async function start(
  session: ConnectorSession,
  options: FieldValues,
  extra: {
    limits?: Partial<ExecutionLimits>;
    typeOverrides?: Readonly<Record<string, CommonType>>;
    signal?: AbortSignal;
  } = {},
): Promise<ResultCursor> {
  const read = session.read;
  if (!read) throw new Error("the session has no read method");
  return read.call(
    session,
    {
      options,
      limits: { ...WIDE, ...extra.limits },
      ...(extra.typeOverrides ? { typeOverrides: extra.typeOverrides } : {}),
    },
    { signal: extra.signal ?? new AbortController().signal },
  );
}

async function readAll(
  session: ConnectorSession,
  options: FieldValues,
  extra: Parameters<typeof start>[2] = {},
): Promise<{ columns: ResultCursor["columns"]; rows: Row[]; batches: number[] }> {
  const cursor = await start(session, options, extra);
  const rows: Row[] = [];
  const batches: number[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      batches.push(batch.length);
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return { columns: cursor.columns, rows, batches };
}

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return expect.unreachable("it should have failed");
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/**
 * A fake network gateway, for a service with `https` that cannot be raised here. It answers with
 * `answer` and, like the real one, follows redirects unless `manual` or `error` is asked. It notes
 * each address that was asked.
 */
function scriptedNetwork(answer: (url: URL) => Response): {
  network: ConnectorNetwork;
  asked: string[];
} {
  const asked: string[] = [];
  const network: ConnectorNetwork = {
    endpoint: async (target) => ({
      host: "192.0.2.10",
      port: target.port,
      serverName: target.host,
    }),
    fetch: async (input, init = {}) => {
      let url = new URL(String(input));
      for (let hop = 0; hop < 5; hop += 1) {
        asked.push(url.href);
        const response = answer(url);
        const location = response.headers.get("location");
        if (location === null || init.redirect === "manual") return response;
        if (init.redirect === "error") {
          throw new SourceError("configuration", "The server answered with a redirection");
        }
        url = new URL(location, url);
      }
      throw new SourceError("unavailable", "The server redirected too many times");
    },
  };
  return { network, asked };
}

/** All the text an error or a report can show, with its causes and the source message. */
function everythingAbout(error: unknown): string {
  const data = toSourceErrorData(error);
  return `${String(error)} ${JSON.stringify(error)} ${JSON.stringify(data)} ${
    error instanceof Error && error.cause ? String(error.cause) : ""
  }`;
}

describe("la prueba de conexión", () => {
  it("pasa paso a paso, manda la credencial en su cabecera y nunca pide una escritura", async () => {
    const { service, context, config } = await rig();
    const report = await connector.test(config(), context);
    expect(report.ok).toBe(true);
    expect(report.steps).toEqual([
      { step: "resolve", status: "passed" },
      { step: "connect", status: "passed" },
      { step: "authenticate", status: "passed" },
      { step: "read", status: "passed" },
      { step: "write_check", status: "passed" },
    ]);
    // The service does not announce that one can write: nothing is claimed, one way or the other.
    expect(report.writeAccess).toBe("unknown");
    const [get, options] = service.log;
    expect(get).toMatchObject({ method: "GET", target: "/" });
    expect(get?.headers.authorization).toBe(`Bearer ${service.tokens.reader}`);
    expect(get?.headers.accept).toBe("application/json");
    expect(options).toMatchObject({ method: "OPTIONS" });
    expect(service.stats.writes).toBe(0);
  });

  it("avisa cuando el servicio anuncia que la credencial puede escribir", async () => {
    const { service, context, config } = await rig();
    const report = await connector.test(config({ token: service.tokens.writer }), context);
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("detected");
    expect(service.stats.writes).toBe(0);
    expect(service.log.map((request) => request.method)).toEqual(["GET", "OPTIONS"]);
  });

  it("cada falla cae en su paso y en su clase", async () => {
    const { service, context, config } = await rig();
    const failure = async (changes: Record<string, string | number | boolean>) => {
      const report = await connector.test(config(changes), context);
      expect(report.ok).toBe(false);
      const failed = report.steps.filter((step) => step.status === "failed");
      expect(failed).toHaveLength(1);
      // Nothing after the step that failed.
      expect(report.steps.at(-1)?.status).toBe("failed");
      expect(report.writeAccess).toBe("unknown");
      return failed[0];
    };
    expect(await failure({ token: "otra-clave-equivocada-91" })).toMatchObject({
      step: "authenticate",
      error: { errorClass: "authentication" },
    });
    expect(await failure({ token: service.tokens.nobody })).toMatchObject({
      step: "read",
      error: { errorClass: "permission" },
    });
    expect(await failure({ testPath: "/no-existe" })).toMatchObject({
      step: "read",
      error: { errorClass: "configuration" },
    });
    expect(await failure({ baseUrl: "http://127.0.0.1:1/api/v1" })).toMatchObject({
      step: "connect",
      error: { errorClass: "unavailable" },
    });
    expect(await failure({ baseUrl: "no es una dirección" })).toMatchObject({
      step: "resolve",
      error: { errorClass: "configuration" },
    });
  });

  it("abrir una sesión falla igual que la prueba, sin esperar a la primera lectura", async () => {
    const { service, open } = await rig();
    expect(
      sourceErrorClass(await rejection(() => open({ token: "otra-clave-equivocada-91" }))),
    ).toBe("authentication");
    expect(sourceErrorClass(await rejection(() => open({ token: service.tokens.nobody })))).toBe(
      "permission",
    );
  });

  it("una respuesta del servicio que pide esperar se espera, y una caída se informa", async () => {
    const { service, context, config } = await rig();
    let calls = 0;
    service.route("/inestable", (_request, response) => {
      calls += 1;
      if (calls < 3) response.writeHead(503, { "retry-after": "0" });
      else response.writeHead(200, { "content-type": "application/json" });
      response.end(calls < 3 ? "" : "{}");
    });
    service.route("/caido", (_request, response) => {
      response.writeHead(502);
      response.end();
    });
    expect((await connector.test(config({ testPath: "/inestable" }), context)).ok).toBe(true);
    const down = await connector.test(config({ testPath: "/caido" }), context);
    expect(down.steps.at(-1)).toMatchObject({
      step: "read",
      status: "failed",
      error: { errorClass: "unavailable" },
    });
  });
});

describe("la credencial", () => {
  it("viaja en la cabecera elegida, y solo en ella", async () => {
    const { service, context, config } = await rig({ header: "x-llave" });
    const report = await connector.test(
      config({ authType: "header", headerName: "X-Llave", token: service.tokens.reader }),
      context,
    );
    expect(report.ok).toBe(true);
    const [get] = service.log;
    expect(get?.headers["x-llave"]).toBe(service.tokens.reader);
    expect(get?.headers.authorization).toBeUndefined();
    expect(JSON.stringify(service.log)).not.toContain("Bearer");
  });

  it("sin credencial no manda ninguna cabecera de autenticación", async () => {
    const { service, context, config } = await rig();
    service.route("/publico", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"ok":true}');
    });
    const report = await connector.test(
      config({ authType: "none", testPath: "/publico", token: "" }),
      context,
    );
    expect(report.ok).toBe(true);
    expect(service.log[0]?.headers.authorization).toBeUndefined();
  });

  it("no acepta una cabecera que maneja la conexión, ni una clave que una cabecera no puede llevar", async () => {
    const { context, config, service } = await rig();
    for (const name of [
      "Host",
      "Content-Length",
      "Cookie",
      "Proxy-Authorization",
      "X Llave",
      "x:y",
    ]) {
      const report = await connector.test(
        config({ authType: "header", headerName: name, token: "una-clave-larga-123" }),
        context,
      );
      expect(report.steps[0], name).toMatchObject({
        step: "resolve",
        status: "failed",
        error: { errorClass: "configuration" },
      });
    }
    const report = await connector.test(config({ token: "clave-con-€-fuera-de-latin1" }), context);
    expect(report.steps[0]).toMatchObject({
      status: "failed",
      error: { errorClass: "configuration" },
    });
    expect(JSON.stringify(report)).not.toContain("clave-con");
    expect(service.log).toHaveLength(0);
  });

  it("un servicio que repite la credencial en lo que responde no la deja salir en ningún error", async () => {
    const { service, context, config, logs, open } = await rig();
    const token = service.tokens.reader;
    service.route("/eco", (request, response) => {
      response.writeHead(500, { "x-eco": String(request.headers.authorization) });
      response.end(JSON.stringify({ error: `falló con ${String(request.headers.authorization)}` }));
    });
    service.route("/eco-ok", (request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ datos: `${String(request.headers.authorization)}` }));
    });
    const session = await open();
    const error = await rejection(() => readAll(session, { path: "/eco" }));
    expect(sourceErrorClass(error)).toBe("unavailable");
    expect(everythingAbout(error)).not.toContain(token);
    const report = await connector.test(config({ testPath: "/eco" }), context);
    expect(JSON.stringify(report)).not.toContain(token);
    const notAList = await rejection(() =>
      readAll(session, { path: "/eco-ok", recordsPath: "datos" }),
    );
    expect(sourceErrorClass(notAList)).toBe("configuration");
    expect(everythingAbout(notAList)).not.toContain(token);
    expect(JSON.stringify(logs.logged)).not.toContain(token);
  });
});

describe("a dónde puede llegar una petición", () => {
  it("un destino de metadatos no se alcanza: ni escrito como dirección, ni por un nombre", async () => {
    const resolve: Resolver = async (host) =>
      host === "disfrazado.ejemplo.test" ? ["169.254.169.254"] : [];
    const { context, config, open } = await rig({ resolve });
    for (const baseUrl of [
      "http://169.254.169.254/latest",
      "http://[fd00:ec2::254]/latest",
      "http://disfrazado.ejemplo.test/latest",
      "http://0xA9FEA9FE/latest",
    ]) {
      const report = await connector.test(config({ baseUrl }), context);
      expect(report.steps[0], baseUrl).toMatchObject({
        step: "resolve",
        status: "failed",
        error: { errorClass: "configuration", message: "That destination is not allowed" },
      });
      expect(sourceErrorClass(await rejection(() => open({ baseUrl })))).toBe("configuration");
    }
  });

  it("si la instalación cierra las redes privadas, esta máquina tampoco", async () => {
    const { service, open } = await rig({ policy: { privateNetworks: "deny", blocked: [] } });
    expect(sourceErrorClass(await rejection(() => open()))).toBe("configuration");
    expect(service.stats.requests).toBe(0);
  });

  it("una redirección a metadatos no se sigue, con o sin credencial", async () => {
    const { service, open } = await rig();
    service.route("/a-metadata", (_request, response) => {
      response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      response.end();
    });
    // Without a credential, the connection test asks for a path that does not require it.
    service.route("/abierto", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"ok":true}');
    });
    for (const auth of [{ authType: "bearer" }, { authType: "none" }] as const) {
      const session = await open({ ...auth, testPath: "/abierto" });
      const error = await rejection(() => readAll(session, { path: "/a-metadata" }));
      expect(sourceErrorClass(error)).toBe("configuration");
      expect(everythingAbout(error)).not.toContain("169.254");
    }
  });

  it("una redirección a otro servidor no se sigue, aunque la instalación deje llegar a él", async () => {
    // The other server is on this machine, which the default rule lets reach: it is what an outside
    // service that redirects to an internal one nobody wrote would do.
    const other = await rig();
    other.service.route("/interno", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"datos":[{"secreto":1}]}');
    });
    const interno = `${other.service.origin}/api/v1/interno?token=no-sale`;
    for (const auth of [
      { authType: "bearer" },
      { authType: "header", headerName: "X-Llave" },
      { authType: "none" },
    ] as const) {
      const { service, open } = await rig(auth.authType === "header" ? { header: "x-llave" } : {});
      service.route("/sale", (_request, response) => {
        response.writeHead(302, { location: interno });
        response.end();
      });
      service.route("/abierto", (_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end('{"ok":true}');
      });
      const session = await open({ ...auth, token: service.tokens.reader, testPath: "/abierto" });
      const error = await rejection(() =>
        readAll(session, { path: "/sale", recordsPath: "datos" }),
      );
      expect(sourceErrorClass(error), auth.authType).toBe("configuration");
      expect(toSourceErrorData(error)?.message).toBe("The service redirected to another server");
      expect(everythingAbout(error)).not.toContain("no-sale");
      expect(everythingAbout(error)).not.toContain(other.service.origin);
    }
    expect(other.service.stats.requests).toBe(0);
  });

  it("una redirección dentro del mismo servicio se sigue, con la credencial que sea", async () => {
    const { service, open } = await rig({ header: "x-llave" });
    service.route("/viejo", (_request, response) => {
      response.writeHead(301, { location: `${SERVICE_PREFIX}/tipos` });
      response.end();
    });
    const session = await open({
      authType: "header",
      headerName: "X-Llave",
      token: service.tokens.reader,
    });
    const { rows } = await readAll(session, { path: "/viejo", recordsPath: "datos" });
    expect(rows.length).toBeGreaterThan(0);
    // The service asked for the key in its header also on the second hop, and received it.
    const hops = service.log.filter((request) => /^\/(viejo|tipos)/.test(request.target));
    expect(hops.map((request) => request.target)).toEqual(["/viejo", "/tipos"]);
    expect(hops[1]?.headers["x-llave"]).toBe(service.tokens.reader);

    // A redirect that does not end is cut.
    service.route("/vuelta", (_request, response) => {
      response.writeHead(302, { location: `${SERVICE_PREFIX}/vuelta` });
      response.end();
    });
    const loop = await rejection(() => readAll(session, { path: "/vuelta" }));
    expect(sourceErrorClass(loop)).toBe("unavailable");
    expect(service.log.filter((request) => request.target === "/vuelta")).toHaveLength(6);
  });

  it("sin permitir http, una redirección a http no se pide, ni sin la credencial", async () => {
    const { network, asked } = scriptedNetwork((url) => {
      if (url.protocol === "http:") return json({ datos: [{ id: 1 }] });
      if (url.pathname === "/v1/sale") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://api.ejemplo.test/v1/datos" },
        });
      }
      return json({ ok: true });
    });
    const logs = createTestContext();
    const session = await connector.open(
      { baseUrl: "https://api.ejemplo.test/v1", authType: "bearer", token: "ficha-de-prueba" },
      { signal: logs.signal, network, log: logs.log },
    );
    sessions.push(session);
    const error = await rejection(() => readAll(session, { path: "/sale", recordsPath: "datos" }));
    expect(sourceErrorClass(error)).toBe("configuration");
    expect(asked.some((href) => href.startsWith("http:"))).toBe(false);
  });

  it("el enlace a la página siguiente solo vale si es del mismo servidor", async () => {
    const other = await rig();
    const { service, open } = await rig();
    const links: Record<string, string> = {
      ajeno: `${other.service.origin}/api/v1/tipos`,
      metadatos: "http://169.254.169.254/latest",
      relativo: "/api/v1/pagina2",
      raro: "http://[no-es-una-direccion",
    };
    for (const [name, link] of Object.entries(links)) {
      service.route(`/enlaza-${name}`, (_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ datos: [{ id: 1 }], siguiente: link }));
      });
    }
    service.route("/pagina2", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ datos: [{ id: 2 }], siguiente: null }));
    });
    const session = await open();
    const read = (name: string) =>
      readAll(session, {
        path: `/enlaza-${name}`,
        recordsPath: "datos",
        pagination: "next_url",
        nextPath: "siguiente",
      });
    for (const name of ["ajeno", "metadatos", "raro"]) {
      const error = await rejection(() => read(name));
      expect(sourceErrorClass(error), name).toBe("configuration");
      expect(everythingAbout(error)).not.toContain("169.254");
      expect(everythingAbout(error)).not.toContain(other.service.origin);
    }
    expect(other.service.stats.requests).toBe(0);
    expect((await read("relativo")).rows).toEqual([[1], [2]]);
  });

  it("una ruta que se sale del servicio se rechaza antes de pedir nada", async () => {
    const other = await rig();
    const { service, open } = await rig();
    const session = await open();
    const before = service.stats.requests;
    for (const path of [
      "//otro.ejemplo.test/x",
      `${other.service.origin}/api/v1/tipos`,
      "tipos",
      "/../admin",
      "/%2e%2e/admin",
      "/a/./b",
      "/a?x=1",
      "/a#h",
      "/a\\b",
      "/a b",
    ]) {
      const error = await rejection(() => readAll(session, { path }));
      expect(sourceErrorClass(error), path).toBe("configuration");
    }
    expect(service.stats.requests).toBe(before);
    expect(other.service.stats.requests).toBe(0);
  });

  it("una ruta que sube con barras o puntos codificados no llega al servicio", async () => {
    // Both values can come from something already saved: the test path, from the connection, and
    // the path, from the options of a loaded table. The rejection touches neither of the two.
    const { service, context, config, open } = await rig();
    const session = await open();
    const before = service.stats.requests;
    for (const hostile of ["/..%2Fadmin", "/%5C..%5Cadmin", "/x%252F%252E%252E%252Fadmin"]) {
      const report = await connector.test(config({ testPath: hostile }), context);
      expect(report.steps, hostile).toMatchObject([
        { step: "resolve", status: "failed", error: { errorClass: "configuration" } },
      ]);
      const opening = await rejection(() => open({ testPath: hostile }));
      expect(sourceErrorClass(opening), hostile).toBe("configuration");
      const reading = await rejection(() => readAll(session, { path: hostile }));
      expect(sourceErrorClass(reading), hostile).toBe("configuration");
      expect(everythingAbout(reading), hostile).not.toContain("admin");
    }
    expect(service.stats.requests).toBe(before);
  });

  it("una barra codificada que no sube llega al servicio como se escribió", async () => {
    const { service, open, targets } = await rig();
    service.route("/archivos/", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('[{"id":1}]');
    });
    service.route("/archivos/a%2Fb", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('[{"id":1}]');
    });
    const session = await open();
    const { rows } = await readAll(session, { path: "/archivos/a%2Fb" });
    expect(rows).toEqual([[1]]);
    expect(targets("/archivos/").map((request) => request.target)).toEqual(["/archivos/a%2Fb"]);
  });

  it("con una dirección sin ruta, la prueba y la lectura piden la ruta tal como se escribió", async () => {
    const { service, context, config, open } = await rig();
    const bare = { baseUrl: service.origin, testPath: `${SERVICE_PREFIX}/` };
    expect((await connector.test(config(bare), context)).ok).toBe(true);
    const session = await open(bare);
    const { rows } = await readAll(session, {
      ...apiTableRead("types").options,
      path: `${SERVICE_PREFIX}${apiTableRead("types").options.path}`,
    });
    expect(rows).toHaveLength(
      conformanceFixture().tables.find((table) => table.key === "types")?.rows.length ?? 0,
    );
  });

  it("una // en la ruta de la dirección del servicio no lleva la petición a otro servidor", async () => {
    const other = await rig();
    const { service, context, config } = await rig();
    const host = new URL(other.service.origin).host;
    await connector.test(
      config({ baseUrl: `${service.origin}//${host}${SERVICE_PREFIX}` }),
      context,
    );
    expect(service.stats.requests).toBeGreaterThan(0);
    expect(other.service.stats.requests).toBe(0);
  });

  it("la dirección del servicio no puede traer usuario, parámetros ni usar http sin permiso", async () => {
    const { service, context, config } = await rig();
    for (const baseUrl of [
      "https://usuario:clave@api.ejemplo.test/v2",
      `${service.baseUrl}?token=abc`,
      `${service.baseUrl}#parte`,
      "ftp://api.ejemplo.test",
    ]) {
      const report = await connector.test(config({ baseUrl }), context);
      expect(report.steps[0], baseUrl).toMatchObject({
        step: "resolve",
        status: "failed",
        error: { errorClass: "configuration" },
      });
      expect(JSON.stringify(report)).not.toContain("clave@");
      expect(JSON.stringify(report)).not.toContain("abc");
    }
    const plain = await connector.test(config({ allowPlainHttp: false }), context);
    expect(plain.steps[0]).toMatchObject({
      status: "failed",
      error: { errorClass: "configuration" },
    });
    expect(service.log).toHaveLength(0);
  });
});

describe("paginación", () => {
  const fixture = conformanceFixture();
  const rowsOf = (key: Parameters<typeof apiTableRead>[0]) =>
    fixture.tables.find((table) => table.key === key)?.rows ?? [];
  const idsOf = (rows: readonly Row[]) => rows.map((row) => row[0]);

  it("por cursor: pide cada página con el cursor que dio la anterior, y se detiene cuando no hay más", async () => {
    const { open, targets } = await rig();
    const session = await open();
    const { rows, columns } = await readAll(session, apiTableRead("long").options);
    expect(columns.map((column) => column.name)).toEqual(["id", "etiqueta"]);
    expect(idsOf(rows)).toEqual(rowsOf("long").map((row) => row[0]));
    const requests = targets("/largo");
    // The service gives 60 per page even if 100 are asked.
    expect(requests.map((request) => new URL(request.target, "http://x.invalid").search)).toEqual([
      "?limite=100",
      "?limite=100&cursor=c60",
      "?limite=100&cursor=c120",
      "?limite=100&cursor=c180",
      "?limite=100&cursor=c240",
    ]);
  });

  it("por número de página: sigue hasta una página vacía", async () => {
    const { open, targets } = await rig();
    const session = await open();
    const { rows } = await readAll(session, apiTableRead("hostile").options);
    expect(rows).toHaveLength(rowsOf("hostile").length);
    expect(targets("/hostil").map((request) => request.target)).toEqual([
      "/hostil?tamano=50&pagina=1",
      "/hostil?tamano=50&pagina=2",
    ]);
  });

  it("por número de página, empezando donde dice la persona", async () => {
    const { open, targets } = await rig();
    const session = await open();
    const { rows } = await readAll(session, {
      ...apiTableRead("hostile").options,
      firstPage: 0,
    });
    // Page 0 of the simulated service is before the start: it comes empty and ends there.
    expect(rows).toEqual([]);
    expect(targets("/hostil").map((request) => request.target)).toEqual([
      "/hostil?tamano=50&pagina=0",
    ]);
  });

  it("por desplazamiento: suma lo que llegó, no lo que se pidió", async () => {
    const { open, targets } = await rig();
    const session = await open();
    const { rows } = await readAll(session, {
      ...apiTableRead("hostile_column").options,
      pageSize: 1,
    });
    expect(rows).toHaveLength(2);
    expect(targets("/columna_rara").map((request) => request.target)).toEqual([
      "/columna_rara?tamano=1&desde=0",
      "/columna_rara?tamano=1&desde=1",
      "/columna_rara?tamano=1&desde=2",
    ]);
  });

  it("por enlace: sigue el enlace que da el servicio, tal cual, y se detiene cuando no hay", async () => {
    const { open, targets } = await rig();
    const session = await open();
    const { rows } = await readAll(session, {
      ...apiTableRead("hostile_table").options,
      query: "estado=abierto",
    });
    expect(rows).toHaveLength(2);
    expect(targets("/tabla_rara").map((request) => request.target)).toEqual([
      "/tabla_rara?estado=abierto",
      "/tabla_rara?desde=1",
    ]);
  });

  it("los parámetros fijos viajan en cada petición, antes de los de la paginación", async () => {
    const { open, targets } = await rig();
    const session = await open();
    await readAll(session, {
      ...apiTableRead("long").options,
      query: "estado=abierto&orden=id",
    });
    for (const request of targets("/largo")) {
      expect(request.target).toMatch(/^\/largo\?estado=abierto&orden=id&limite=100/);
    }
  });

  it("una sola página, sin paginación, hace una sola petición", async () => {
    const { open, targets } = await rig();
    const session = await open();
    const types = apiTableRead("types");
    const { rows } = await readAll(session, types.options, {
      ...(types.typeOverrides ? { typeOverrides: types.typeOverrides } : {}),
    });
    expect(rows).toHaveLength(3);
    expect(targets("/tipos")).toHaveLength(1);
  });

  it("entrega por lotes del tamaño pedido, también cuando una página trae más", async () => {
    const { open } = await rig();
    const session = await open();
    const { batches, rows } = await readAll(session, apiTableRead("long").options, {
      limits: { maxBatchRows: 25 },
    });
    expect(rows).toHaveLength(250);
    expect(Math.max(...batches)).toBe(25);
    expect(batches.every((size) => size > 0)).toBe(true);
  });

  it("al llegar al tope de filas no pide más páginas", async () => {
    const { open, targets } = await rig();
    const session = await open();
    const { rows } = await readAll(session, apiTableRead("long").options, {
      limits: { maxRows: 10, maxBatchRows: 4 },
    });
    expect(rows).toHaveLength(10);
    expect(targets("/largo")).toHaveLength(1);

    const { rows: more } = await readAll(session, apiTableRead("long").options, {
      limits: { maxRows: 70 },
    });
    expect(more).toHaveLength(70);
    expect(targets("/largo")).toHaveLength(3);
  });

  it("cerrar el resultado antes de leerlo todo no pide más páginas", async () => {
    const { open, targets } = await rig();
    const session = await open();
    const cursor = await start(session, apiTableRead("long").options, {
      limits: { maxBatchRows: 10 },
    });
    expect((await cursor.next())?.length).toBe(10);
    await cursor.close();
    expect(await cursor.next()).toBeNull();
    expect(targets("/largo")).toHaveLength(1);
  });
});

describe("límite de peticiones", () => {
  it("una lectura que necesita más peticiones que el tope se detiene con un error de límite", async () => {
    const { open, targets } = await rig();
    const session = await open();
    const error = await rejection(() =>
      readAll(session, { ...apiTableRead("long").options, maxPages: 3 }),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(targets("/largo")).toHaveLength(3);
    // The same service, with enough cap, is read whole.
    const { rows } = await readAll(session, { ...apiTableRead("long").options, maxPages: 5 });
    expect(rows).toHaveLength(250);
  });

  it("un servicio que nunca termina no se pide sin fin", async () => {
    const { service, open, targets } = await rig();
    let page = 0;
    service.route("/infinito", (_request, response) => {
      page += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ datos: [{ id: page }], siguiente: `c${page}` }));
    });
    const session = await open();
    const error = await rejection(() =>
      readAll(session, {
        path: "/infinito",
        recordsPath: "datos",
        pagination: "cursor",
        nextPath: "siguiente",
        maxPages: 7,
      }),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(targets("/infinito")).toHaveLength(7);
  });

  it("un servicio que ignora la paginación y repite la misma página se corta como un error", async () => {
    const { service, open, targets } = await rig();
    service.route("/repite", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ datos: [{ id: 1 }], siguiente: "x", otro: Math.random() > 2 }));
    });
    service.route("/ignora", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ datos: [{ id: 1 }] }));
    });
    const session = await open();
    for (const [path, pagination] of [
      ["/repite", "cursor"],
      ["/ignora", "page"],
      ["/ignora", "offset"],
    ] as const) {
      const error = await rejection(() =>
        readAll(session, { path, recordsPath: "datos", pagination, nextPath: "siguiente" }),
      );
      expect(sourceErrorClass(error), `${path} ${pagination}`).toBe("configuration");
    }
    expect(targets("/ignora").length).toBeLessThanOrEqual(4);
  });

  it("un cursor que vuelve a uno anterior se corta, sin entregar filas repetidas", async () => {
    const { service, open, targets } = await rig();
    // A, B, A, B...: none repeats twice in a row.
    service.route("/ciclo", (request, response) => {
      const cursor = new URL(request.url ?? "/", "http://x.invalid").searchParams.get("cursor");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          datos: [{ id: cursor ?? "inicio" }],
          siguiente: cursor === "A" ? "B" : "A",
        }),
      );
    });
    const session = await open();
    const error = await rejection(() =>
      readAll(
        session,
        { path: "/ciclo", recordsPath: "datos", pagination: "cursor", nextPath: "siguiente" },
        { limits: { maxRows: 20 } },
      ),
    );
    expect(sourceErrorClass(error)).toBe("configuration");
    expect(targets("/ciclo")).toHaveLength(3);
  });

  it("un cursor numérico que no cabe exacto en un número viaja con todos sus dígitos", async () => {
    const { service, open, targets } = await rig();
    service.route("/numerico", (request, response) => {
      const cursor = new URL(request.url ?? "/", "http://x.invalid").searchParams.get("cursor");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        cursor === null
          ? '{"datos":[{"id":1}],"siguiente":12345678901234567890}'
          : '{"datos":[{"id":2}],"siguiente":null}',
      );
    });
    const session = await open();
    const { rows } = await readAll(session, {
      path: "/numerico",
      recordsPath: "datos",
      pagination: "cursor",
      nextPath: "siguiente",
    });
    expect(rows).toEqual([[1], [2]]);
    expect(targets("/numerico")[1]?.target).toBe("/numerico?limit=100&cursor=12345678901234567890");
  });

  it("una respuesta con demasiados valores es un error de límite, antes de leerla", async () => {
    const { service, open } = await rig();
    const values = `[${"0,".repeat(MAX_ANSWER_VALUES)}0]`;
    service.route("/enorme", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(`{"datos":[{"lista":${values}}]}`);
    });
    const session = await open();
    const error = await rejection(() =>
      readAll(session, { path: "/enorme", recordsPath: "datos" }),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
  });

  it("el servicio que pide ir más despacio se espera y la lectura sigue", async () => {
    const { service, open } = await rig({ throttleEvery: 2 });
    const session = await open();
    const { rows } = await readAll(session, apiTableRead("long").options);
    expect(rows).toHaveLength(250);
    expect(service.stats.throttled).toBeGreaterThan(0);
  });

  it("si sigue pidiendo esperar, o pide esperar demasiado, la lectura se detiene con un error de límite", async () => {
    const { service, open, targets } = await rig();
    service.route("/saturado", (_request, response) => {
      response.writeHead(429, { "retry-after": "0" });
      response.end();
    });
    service.route("/manana", (_request, response) => {
      response.writeHead(429, { "retry-after": "3600" });
      response.end();
    });
    const session = await open();
    const started = Date.now();
    const saturated = await rejection(() => readAll(session, { path: "/saturado" }));
    expect(sourceErrorClass(saturated)).toBe("limit_exceeded");
    // The request and three retries.
    expect(targets("/saturado")).toHaveLength(4);
    const tomorrow = await rejection(() => readAll(session, { path: "/manana" }));
    expect(sourceErrorClass(tomorrow)).toBe("limit_exceeded");
    // It did not wait an hour: it returned the limit on the spot.
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(targets("/manana")).toHaveLength(1);
  });

  it("cancelar mientras espera corta la espera", async () => {
    const { service, open } = await rig();
    service.route("/espera", (_request, response) => {
      response.writeHead(429, { "retry-after": "5" });
      response.end();
    });
    const session = await open();
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("cancelado")), 150);
    const started = Date.now();
    const error = await rejection(() =>
      readAll(session, { path: "/espera" }, { signal: controller.signal }),
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("cancelado");
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("una respuesta más grande que el tope es un error de límite, la anuncie o no", async () => {
    const { service, open, logs } = await rig();
    // It announces its size: it is discarded without reading it.
    service.route("/anuncia", (_request, response) => {
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(MAX_RESPONSE_BYTES + 1),
      });
      response.write("[");
    });
    // It does not announce it: it is cut on passing the cap.
    const chunk = `${"0,".repeat(512 * 1024)}`;
    service.route("/sin-anunciar", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write("[");
      let sent = 0;
      const more = () => {
        while (sent <= MAX_RESPONSE_BYTES && !response.destroyed) {
          sent += chunk.length;
          if (!response.write(chunk)) {
            response.once("drain", more);
            return;
          }
        }
        response.end("0]");
      };
      more();
    });
    const session = await open();
    for (const path of ["/anuncia", "/sin-anunciar"]) {
      const error = await rejection(() => readAll(session, { path }));
      // If it gives another class again, the red says the underlying failure (ADR 0145).
      const seen = JSON.stringify([toSourceErrorData(error), logs.logged]);
      expect(sourceErrorClass(error), `${path} ${seen}`).toBe("limit_exceeded");
    }
    await vi_waitFor(() => service.stats.inFlight === 0);
  });

  it("los registros con demasiadas columnas son un error de límite", async () => {
    const { service, open } = await rig();
    const wide = Object.fromEntries(
      Array.from({ length: MAX_COLUMNS + 1 }, (_, index) => [`c${index}`, index]),
    );
    service.route("/ancho", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ datos: [wide] }));
    });
    const session = await open();
    const error = await rejection(() => readAll(session, { path: "/ancho", recordsPath: "datos" }));
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
  });

  it("el tope de bytes de la lectura se hace cumplir", async () => {
    const { open } = await rig();
    const session = await open();
    const error = await rejection(() =>
      readAll(session, apiTableRead("long").options, { limits: { maxBytesRead: 500 } }),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    const cursor = await start(session, apiTableRead("long").options);
    while ((await cursor.next()) !== null) {
      // Everything is read so the counts are complete.
    }
    expect(cursor.stats().bytesRead ?? 0).toBeGreaterThan(5_000);
    await cursor.close();
  });
});

describe("lo que responde el servicio", () => {
  it("cada estado cae en su clase, con un mensaje fijo que no repite la ruta", async () => {
    const { service, open } = await rig();
    for (const status of [400, 404, 405, 410, 422, 500, 502, 503, 504]) {
      service.route(`/estado-${status}`, (_request, response) => {
        response.writeHead(status);
        response.end(JSON.stringify({ error: "detalle-privado-del-servicio" }));
      });
    }
    const session = await open();
    const expected: Record<number, string> = {
      400: "configuration",
      404: "configuration",
      405: "configuration",
      410: "configuration",
      422: "configuration",
      500: "unavailable",
      502: "unavailable",
      503: "unavailable",
      504: "timeout",
    };
    for (const [status, errorClass] of Object.entries(expected)) {
      const error = await rejection(() => readAll(session, { path: `/estado-${status}` }));
      expect(sourceErrorClass(error), status).toBe(errorClass);
      const data = toSourceErrorData(error);
      expect(data?.message, status).not.toContain("estado");
      // It names the path the person typed, not the service's whole address.
      expect(data?.sourceMessage, status).toBe(`HTTP ${status} on GET /estado-${status}`);
      expect(everythingAbout(error)).not.toContain("detalle-privado");
    }
  });

  it("una falla en una página que enlazó el servicio no repite la ruta del enlace", async () => {
    const { service, open } = await rig();
    service.route("/primera", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          datos: [{ id: 1 }],
          siguiente: `${SERVICE_PREFIX}/firmado/clave-del-enlace`,
        }),
      );
    });
    service.route("/firmado/clave-del-enlace", (_request, response) => {
      response.writeHead(500);
      response.end();
    });
    const session = await open();
    const error = await rejection(() =>
      readAll(session, {
        path: "/primera",
        recordsPath: "datos",
        pagination: "next_url",
        nextPath: "siguiente",
      }),
    );
    expect(sourceErrorClass(error)).toBe("unavailable");
    expect(toSourceErrorData(error)?.sourceMessage).toBe("HTTP 500 on GET /primera (page 2)");
    expect(everythingAbout(error)).not.toContain("clave-del-enlace");
  });

  it("una credencial que el servicio rechaza o limita a mitad de la lectura se informa como tal", async () => {
    const { service, open } = await rig();
    service.route("/vence", (request, response) => {
      response.writeHead(401);
      response.end();
      void request;
    });
    const session = await open();
    expect(sourceErrorClass(await rejection(() => readAll(session, { path: "/vence" })))).toBe(
      "authentication",
    );
  });

  it("lo que no es JSON, o no es una lista de objetos, es un error de configuración", async () => {
    const { service, open } = await rig();
    const answers: Record<string, string> = {
      html: "<html>hola</html>",
      objeto: '{"datos": {"a": 1}}',
      escalares: '{"datos": [1, 2]}',
      sinclave: '{"otra": []}',
    };
    for (const [name, body] of Object.entries(answers)) {
      service.route(`/${name}`, (_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(body);
      });
    }
    const session = await open();
    for (const name of Object.keys(answers)) {
      const error = await rejection(() =>
        readAll(session, { path: `/${name}`, recordsPath: "datos" }),
      );
      expect(sourceErrorClass(error), name).toBe("configuration");
    }
  });

  it("una respuesta vacía, o sin registros, es un resultado sin filas", async () => {
    const { service, open } = await rig();
    service.route("/sin-contenido", (_request, response) => {
      response.writeHead(204);
      response.end();
    });
    service.route("/lista-vacia", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"datos": []}');
    });
    const session = await open();
    expect(await readAll(session, { path: "/sin-contenido" })).toMatchObject({
      rows: [],
      columns: [],
    });
    const empty = await readAll(
      session,
      { path: "/lista-vacia", recordsPath: "datos" },
      { typeOverrides: { id: "integer" } },
    );
    expect(empty.rows).toEqual([]);
    expect(empty.columns).toEqual([{ name: "id", type: "integer" }]);
  });

  it("aplana la respuesta: objetos anidados en columnas, listas en JSON, enteros enormes enteros", async () => {
    const { service, open } = await rig();
    service.route("/pedidos", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        '{"datos": [{"id": 9007199254740993, "cliente": {"nombre": "Ana", "dir": {"ciudad": "Lima"}}, "etiquetas": ["a", "b"], "total": 12.5, "creado": "2031-03-04T08:15:30Z"}]}',
      );
    });
    const session = await open();
    const flat = await readAll(session, { path: "/pedidos", recordsPath: "datos" });
    expect(flat.columns).toEqual([
      { name: "id", type: "integer" },
      { name: "cliente.nombre", type: "text" },
      { name: "cliente.dir.ciudad", type: "text" },
      { name: "etiquetas", type: "json" },
      { name: "total", type: "float" },
      { name: "creado", type: "datetime" },
    ]);
    expect(flat.rows).toEqual([
      ["9007199254740993", "Ana", "Lima", ["a", "b"], 12.5, "2031-03-04T08:15:30Z"],
    ]);
    const shallow = await readAll(session, {
      path: "/pedidos",
      recordsPath: "datos",
      flattenDepth: 1,
    });
    expect(shallow.columns.map((column) => column.name)).toEqual([
      "id",
      "cliente.nombre",
      "cliente.dir",
      "etiquetas",
      "total",
      "creado",
    ]);
    expect(shallow.rows[0]?.[2]).toEqual({ ciudad: "Lima" });
  });

  it("un valor de una página posterior que no cabe en su columna es un error, sin el valor", async () => {
    const { service, open } = await rig();
    service.route("/cambia", (request, response) => {
      const second = new URL(request.url ?? "/", "http://x.invalid").searchParams.has("cursor");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify(
          second
            ? { datos: [{ cantidad: 2.75 }], siguiente: null }
            : { datos: [{ cantidad: 1 }], siguiente: "p2" },
        ),
      );
    });
    const session = await open();
    const options = {
      path: "/cambia",
      recordsPath: "datos",
      pagination: "cursor",
      nextPath: "siguiente",
    };
    const error = await rejection(() => readAll(session, options));
    expect(sourceErrorClass(error)).toBe("configuration");
    expect(everythingAbout(error)).not.toContain("2.75");
    // With the fix the person would make, it is read.
    const fixed = await readAll(session, options, { typeOverrides: { cantidad: "float" } });
    expect(fixed.rows).toEqual([[1], [2.75]]);
  });

  it("un campo que cambia de forma en una página posterior no se pierde en silencio", async () => {
    const { service, open } = await rig();
    const first = { id: 1, monto: 5, cliente: { nombre: "Ana" }, nota: null, etiquetas: ["a"] };
    const later: Record<string, Record<string, unknown>> = {
      // A number that becomes an object: it does not fit in its column.
      montoObjeto: { id: 2, monto: { valor: 98761 } },
      // An object that becomes a number: its columns have nowhere to come from.
      clienteNumero: { id: 2, cliente: 98762 },
      // A column without values on the first page (text) receives an object: it goes as text.
      notaObjeto: { id: 2, nota: { texto: "hola" } },
      // A list (JSON) that becomes an object is still JSON.
      etiquetasObjeto: { id: 2, etiquetas: { principal: "b" } },
      // Empty or null where there was an object: null columns, without error.
      clienteVacio: { id: 2, cliente: {} },
      clienteListaVacia: { id: 2, cliente: [] },
      clienteNulo: { id: 2, cliente: null },
    };
    for (const [name, record] of Object.entries(later)) {
      service.route(`/forma-${name}`, (request, response) => {
        const second = new URL(request.url ?? "/", "http://x.invalid").searchParams.has("cursor");
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify(
            second ? { datos: [record], siguiente: null } : { datos: [first], siguiente: "p2" },
          ),
        );
      });
    }
    const session = await open();
    const read = (name: string) =>
      readAll(session, {
        path: `/forma-${name}`,
        recordsPath: "datos",
        pagination: "cursor",
        nextPath: "siguiente",
      });
    for (const name of ["montoObjeto", "clienteNumero"]) {
      const error = await rejection(() => read(name));
      expect(sourceErrorClass(error), name).toBe("configuration");
      expect(everythingAbout(error), name).not.toContain("9876");
    }
    expect((await read("notaObjeto")).rows[1]).toEqual([2, null, null, '{"texto":"hola"}', null]);
    expect((await read("etiquetasObjeto")).rows[1]).toEqual([
      2,
      null,
      null,
      null,
      { principal: "b" },
    ]);
    for (const name of ["clienteVacio", "clienteListaVacia", "clienteNulo"]) {
      expect((await read(name)).rows[1], name).toEqual([2, null, null, null, null]);
    }
  });
});

describe("la sesión", () => {
  it("cerrarla cierra los resultados que quedaron abiertos, y después no se lee más", async () => {
    const { open, service } = await rig();
    const session = await open();
    const cursor = await start(session, apiTableRead("long").options, {
      limits: { maxBatchRows: 10 },
    });
    expect((await cursor.next())?.length).toBe(10);
    await session.close();
    expect(await cursor.next()).toBeNull();
    await session.close();
    const error = await rejection(() => start(session, apiTableRead("long").options));
    expect(String(error)).toContain("closed");
    expect(service.stats.requests).toBeLessThanOrEqual(2);
  });

  it("cerrar con una página en camino la corta en el acto, sin esperar al servicio", async () => {
    const { service, open } = await rig();
    let calls = 0;
    service.route("/medio", (_request, response) => {
      calls += 1;
      if (calls === 1) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ datos: [{ id: 1 }, { id: 2 }], siguiente: "p2" }));
        return;
      }
      // The second page takes five seconds, or until whoever asked cuts.
      const timer = setTimeout(() => response.end("{}"), 5_000);
      response.once("close", () => clearTimeout(timer));
    });
    const session = await open();
    const options = {
      path: "/medio",
      recordsPath: "datos",
      pagination: "cursor",
      nextPath: "siguiente",
    };
    for (const closing of ["result", "session"] as const) {
      calls = 0;
      const cursor = await start(session, options);
      expect(await cursor.next()).toEqual([[1], [2]]);
      const pending = cursor.next().then(
        () => "finished",
        () => "failed",
      );
      await vi_waitFor(() => calls === 2);
      const started = Date.now();
      if (closing === "result") await cursor.close();
      else await session.close();
      expect(Date.now() - started, closing).toBeLessThan(1_000);
      expect(await pending).toBe("failed");
      await vi_waitFor(() => service.stats.inFlight === 0);
      if (closing === "result") continue;
      expect(await cursor.next()).toBeNull();
    }
  });

  it("cerrar la sesión mientras llega la primera página de una lectura la corta en el acto", async () => {
    const { service, open } = await rig();
    service.route("/tarda", (_request, response) => {
      const timer = setTimeout(() => response.end('{"datos":[]}'), 5_000);
      response.once("close", () => clearTimeout(timer));
    });
    const session = await open();
    const reading = start(session, { path: "/tarda", recordsPath: "datos" }).then(
      async (cursor) => {
        await cursor.close();
        return "opened";
      },
      () => "failed",
    );
    await vi_waitFor(() => service.log.some((request) => request.target === "/tarda"));
    const started = Date.now();
    await session.close();
    expect(await reading).toBe("failed");
    expect(Date.now() - started).toBeLessThan(1_000);
    await vi_waitFor(() => service.stats.inFlight === 0);
  });

  it("cancelar la prueba mientras se busca el nombre del servidor la corta", async () => {
    const never: Resolver = () => new Promise(() => {});
    const { context, config } = await rig({ resolve: never });
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("cancelado")), 100);
    const started = Date.now();
    const error = await rejection(() =>
      connector.test(config({ baseUrl: "http://lento.ejemplo.test/api" }), {
        ...context,
        signal: controller.signal,
      }),
    );
    expect((error as Error).message).toBe("cancelado");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("no lee lo que sube una persona ni un recurso del catálogo: no tiene", async () => {
    const { open } = await rig();
    const session = await open();
    const read = session.read;
    if (!read) throw new Error("no read");
    const signal = new AbortController().signal;
    const upload = {
      name: "datos.csv",
      size: 1,
      async *stream() {
        yield new Uint8Array([1]);
      },
    };
    for (const request of [
      { options: { path: "/tipos" }, upload },
      { options: { path: "/tipos" }, resource: ["tipos"] },
    ]) {
      const error = await rejection(() =>
        read.call(session, { ...request, limits: WIDE }, { signal }),
      );
      expect(sourceErrorClass(error), JSON.stringify(request.options)).toBe("configuration");
    }
  });

  it("las opciones que no calzan con el manifiesto las rechaza el contrato, sin pedir nada", async () => {
    const { service, open } = await rig();
    const session = await open();
    const read = session.read;
    if (!read) throw new Error("no read");
    const signal = new AbortController().signal;
    const before = service.log.length;
    for (const [options, field, problem] of [
      [{}, "path", "required"],
      [{ path: "/tipos", pagination: "otra" }, "pagination", "not_an_option"],
      // With this pagination, where the next page is is a required field.
      [{ path: "/tipos", pagination: "cursor" }, "nextPath", "required"],
      [{ path: "/tipos", maxPages: 0 }, "maxPages", "too_small"],
      [{ path: "/tipos", maxPages: 1.5 }, "maxPages", "invalid_type"],
      [{ path: "/tipos", otra: 1 }, "otra", "unknown_field"],
    ] as const) {
      const error = await rejection(() =>
        read.call(session, { options, limits: WIDE }, { signal }),
      );
      expect(error, JSON.stringify(options)).toMatchObject({
        code: "validation_failed",
        details: { reason: "invalid_fields", problems: [{ field, problem }] },
      });
    }
    // Not a single request reached the service.
    expect(service.log.length).toBe(before);
  });

  it("cancelar una lectura en curso corta la petición y deja la sesión usable", async () => {
    const { service, open } = await rig({ pageDelayMs: 400 });
    const session = await open();
    const controller = new AbortController();
    const options = {
      path: "/lento",
      recordsPath: "datos",
      pagination: "cursor",
      pageSize: 10,
      pageSizeParam: "limite",
      nextPath: "siguiente",
    };
    setTimeout(() => controller.abort(new Error("cancelado")), 150);
    const started = Date.now();
    const error = await rejection(() => readAll(session, options, { signal: controller.signal }));
    expect((error as Error).message).toBe("cancelado");
    expect(Date.now() - started).toBeLessThan(1_000);
    // The service stopped serving the request and the connector asked for no other.
    await vi_waitFor(() => service.stats.inFlight === 0);
    const requests = service.stats.requests;
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(service.stats.requests).toBe(requests);
    // A read that already starts cancelled does not even go out.
    const early = new AbortController();
    early.abort(new Error("cancelado antes"));
    const before = service.stats.requests;
    const refused = await rejection(() => readAll(session, options, { signal: early.signal }));
    expect((refused as Error).message).toBe("cancelado antes");
    expect(service.stats.requests).toBe(before);
    expect((await readAll(session, apiTableRead("long").options)).rows).toHaveLength(250);
  });
});

const MIB = 1024 * 1024;
const PIECE = 64 * 1024;

/**
 * A body of `total` bytes delivered in chunks of `PIECE`, and it counts what it was asked.
 * `highWaterMark: 0` so it does not run ahead: what is counted is what whoever really reads asked.
 */
function countedBody(total: number) {
  const counter = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (counter.pulled >= total) {
          controller.close();
          return;
        }
        const size = Math.min(PIECE, total - counter.pulled);
        counter.pulled += size;
        controller.enqueue(new Uint8Array(size).fill(0x20));
      },
      cancel() {
        counter.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { body, counter };
}

describe("el presupuesto de bytes de la lectura", () => {
  const never = new AbortController().signal;

  it("un cuerpo de 8 MiB con un tope de 1 MiB se lee a lo más 1 MiB más un trozo", async () => {
    const { body, counter } = countedBody(8 * MIB);
    const error = await rejection(() =>
      readBody(new Response(body, { status: 200 }), 1 * MIB, never),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(counter.pulled).toBeLessThanOrEqual(1 * MIB + PIECE);
    expect(counter.cancelled).toBe(true);
  });

  it("copia cada trozo al recibirlo, así unos pocos bytes por trozo no gastan de más", async () => {
    const text = '{"valores":["niño","café"]}';
    const sent = new TextEncoder().encode(text);
    const read = await readBody(new Response(reusedChunkBody(sent)), 1 * MIB, never);
    expect(read).toEqual({ text, bytes: sent.byteLength });
  });

  it("un cuerpo que justo cabe se lee entero", async () => {
    const { body, counter } = countedBody(1 * MIB);
    const read = await readBody(new Response(body, { status: 200 }), 1 * MIB, never);
    expect(read.bytes).toBe(1 * MIB);
    expect(counter.pulled).toBe(1 * MIB);
  });

  it("un tamaño anunciado que no cabe se descarta sin leer nada", async () => {
    const { body, counter } = countedBody(8 * MIB);
    const response = new Response(body, {
      status: 200,
      headers: { "content-length": String(8 * MIB) },
    });
    const error = await rejection(() => readBody(response, 1 * MIB, never));
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(counter.pulled).toBe(0);
  });

  it("un cuerpo comprimido cuenta lo que sale de descomprimir, no lo que viaja por la red", async () => {
    // It weighs little on the network (the announced size fits) but comes out as 8 MiB on reading.
    const { body, counter } = countedBody(8 * MIB);
    const response = new Response(body, {
      status: 200,
      headers: { "content-encoding": "gzip", "content-length": "8192" },
    });
    const error = await rejection(() => readBody(response, 1 * MIB, never));
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(counter.pulled).toBeLessThanOrEqual(1 * MIB + PIECE);
    expect(counter.cancelled).toBe(true);
  });

  it("un cuerpo codificado que anuncia más que el tope se descarta sin leer nada", async () => {
    // What is announced is what travels the network: if it already passes the cap, there is no need
    // to read.
    const { body, counter } = countedBody(8 * MIB);
    const response = new Response(body, {
      status: 200,
      headers: { "content-encoding": "gzip", "content-length": String(8 * MIB) },
    });
    const error = await rejection(() => readBody(response, 1 * MIB, never));
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(counter.pulled).toBe(0);
  });

  it("un tope que no es un número corta en el primer trozo, no deja pasar todo", async () => {
    // Comparing against NaN always gives false: the cap has to close, not open.
    const { body, counter } = countedBody(8 * MIB);
    const error = await rejection(() =>
      readBody(new Response(body, { status: 200 }), Number.NaN, never),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(counter.pulled).toBeLessThanOrEqual(PIECE);
    expect(counter.cancelled).toBe(true);
  });

  it("un tope que no es un número tampoco deja pasar un tamaño anunciado", async () => {
    const { body, counter } = countedBody(8 * MIB);
    const response = new Response(body, {
      status: 200,
      headers: { "content-length": String(8 * MIB) },
    });
    const error = await rejection(() => readBody(response, Number.NaN, never));
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(counter.pulled).toBe(0);
  });

  /** A fake network gateway with a large page that counts what it was asked. */
  function bigPageNetwork(firstPage?: string, total = 8 * MIB) {
    const counter = { pulled: 0, cancelled: false };
    const { network, asked } = scriptedNetwork((url) => {
      if (url.pathname === "/v1/primera" && firstPage !== undefined) {
        return json(JSON.parse(firstPage));
      }
      if (url.pathname !== "/v1/grande") return json({ ok: true });
      const counted = countedBody(total);
      // The counter is looked at at the end, so the body updates it in place.
      Object.defineProperty(counter, "pulled", { get: () => counted.counter.pulled });
      Object.defineProperty(counter, "cancelled", { get: () => counted.counter.cancelled });
      return new Response(counted.body, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    return { network, counter, asked };
  }

  async function openOver(network: ConnectorNetwork): Promise<ConnectorSession> {
    const logs = createTestContext();
    const session = await connector.open(
      { baseUrl: "https://api.ejemplo.test/v1", authType: "bearer", token: "ficha-de-prueba" },
      { signal: logs.signal, network, log: logs.log },
    );
    sessions.push(session);
    return session;
  }

  it("la lectura con 1 MiB de presupuesto no consume más de 1 MiB de una página de 8 MiB", async () => {
    const { network, counter } = bigPageNetwork();
    const session = await openOver(network);
    const error = await rejection(() =>
      readAll(
        session,
        { path: "/grande", recordsPath: "datos" },
        { limits: { maxBytesRead: MIB } },
      ),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(toSourceErrorData(error)?.sourceMessage).toBe(`the read went over ${MIB} bytes`);
    expect(counter.pulled).toBeLessThanOrEqual(MIB + PIECE);
    expect(counter.cancelled).toBe(true);
  });

  it("a la segunda página solo le queda lo que sobró de la primera", async () => {
    const first = JSON.stringify({
      datos: [{ id: 1, texto: "x".repeat(300 * 1024) }],
      siguiente: "dos",
    });
    const { network, counter } = bigPageNetwork(first);
    const asked: string[] = [];
    const wrapped: ConnectorNetwork = {
      endpoint: (target) => network.endpoint(target),
      fetch: (input, init) => {
        const url = new URL(String(input));
        asked.push(url.pathname);
        // The second page is the large one: the first is the one above.
        if (url.searchParams.get("cursor") === "dos") {
          return network.fetch(new URL("https://api.ejemplo.test/v1/grande"), init);
        }
        return network.fetch(input, init);
      },
    };
    const session = await openOver(wrapped);
    const error = await rejection(() =>
      readAll(
        session,
        { path: "/primera", recordsPath: "datos", pagination: "cursor", nextPath: "siguiente" },
        { limits: { maxBytesRead: 512 * 1024 } },
      ),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    // What was left over: 512 KiB minus the first page (a bit over 300 KiB).
    expect(counter.pulled).toBeGreaterThan(0);
    expect(counter.pulled).toBeLessThanOrEqual(212 * 1024 + PIECE);
  });

  it("por la puerta a la red de verdad: 8 MiB sin anunciar con 1 MiB de presupuesto", async () => {
    const { service, network, context, config } = await rig();
    const chunk = Buffer.alloc(PIECE, 0x20);
    service.route("/grande-sin-anunciar", (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      let sent = 0;
      const more = () => {
        while (sent < 8 * MIB && !response.destroyed) {
          sent += chunk.length;
          if (!response.write(chunk)) {
            response.once("drain", more);
            return;
          }
        }
        response.end();
      };
      more();
    });
    // It counts what the connector takes from the body, and the size of the last chunk.
    const seen = { bytes: 0, last: 0 };
    const counting: ConnectorNetwork = {
      endpoint: (target) => network.endpoint(target),
      fetch: async (input, init) => {
        const response = await network.fetch(input, init);
        if (response.body === null || !String(input).includes("/grande-sin-anunciar")) {
          return response;
        }
        const reader = response.body.getReader();
        const body = new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              const { done, value } = await reader.read();
              if (done) {
                controller.close();
                return;
              }
              seen.bytes += value.byteLength;
              seen.last = value.byteLength;
              controller.enqueue(value);
            },
            cancel: (reason) => reader.cancel(reason),
          },
          { highWaterMark: 0 },
        );
        return new Response(body, { status: response.status, headers: response.headers });
      },
    };
    const session = await connector.open(config(), { ...context, network: counting });
    sessions.push(session);
    const error = await rejection(() =>
      readAll(
        session,
        { path: "/grande-sin-anunciar", recordsPath: "datos" },
        { limits: { maxBytesRead: MIB } },
      ),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(seen.bytes).toBeGreaterThan(MIB);
    expect(seen.bytes - seen.last).toBeLessThanOrEqual(MIB);
    await vi_waitFor(() => service.stats.inFlight === 0);
  });

  it("un servicio que responde comprimido sin que se lo pidan: se cuenta lo que viaja y falla al leerlo", async () => {
    const { service, open } = await rig();
    // 8 MiB of spaces weigh some 8 KiB compressed. The network gateway does not decompress.
    const packed = gzipSync(Buffer.alloc(8 * MIB, 0x20));
    service.route("/comprimido", (_request, response) => {
      response.writeHead(200, {
        "content-type": "application/json",
        "content-encoding": "gzip",
        "content-length": String(packed.length),
      });
      response.end(packed);
    });
    const session = await open();
    expect(packed.length).toBeGreaterThan(4 * 1024);
    expect(packed.length).toBeLessThan(64 * 1024);
    // With budget to spare, it fails on reading it: they are gzip bytes, not JSON.
    const unreadable = await rejection(() =>
      readAll(session, { path: "/comprimido" }, { limits: { maxBytesRead: 64 * 1024 } }),
    );
    expect(sourceErrorClass(unreadable)).toBe("configuration");
    // What is counted is what travelled (a few KiB), not what would come out of decompressing it (8
    // MiB): with 64 KiB it fits, and with 4 KiB it does not.
    const tooLittle = await rejection(() =>
      readAll(session, { path: "/comprimido" }, { limits: { maxBytesRead: 4 * 1024 } }),
    );
    expect(sourceErrorClass(tooLittle)).toBe("limit_exceeded");
  });

  it("sin presupuesto, el tope de una respuesta sigue siendo el de 16 MiB", async () => {
    const { network, counter } = bigPageNetwork();
    const session = await openOver(network);
    // 8 MiB of spaces bring no records: the read ends empty, but it read it whole.
    const { rows } = await readAll(session, { path: "/grande", recordsPath: "datos" });
    expect(rows).toHaveLength(0);
    expect(counter.pulled).toBe(8 * MIB);
  });

  it("con un presupuesto más grande que el tope de una respuesta, el tope de 16 MiB sigue en pie", async () => {
    const { network, counter } = bigPageNetwork(undefined, 24 * MIB);
    const session = await openOver(network);
    const error = await rejection(() =>
      readAll(
        session,
        { path: "/grande", recordsPath: "datos" },
        { limits: { maxBytesRead: 64 * MIB } },
      ),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(toSourceErrorData(error)?.sourceMessage).toBe(
      `the answer went over ${MAX_RESPONSE_BYTES} bytes`,
    );
    expect(counter.pulled).toBeLessThanOrEqual(MAX_RESPONSE_BYTES + PIECE);
    expect(counter.cancelled).toBe(true);
  });

  // A budget that is not a finite number greater than 0 no longer reaches the connector: the
  // contract rejects it before (ADR 0106). The reader's fix (`readWithinBudget`, ADR 0072) stays as
  // a second defense, and is still tested apart, calling the reader without the contract.
  const NOT_BUDGETS = [
    ["que no es un número", Number.NaN, "nan"],
    ["infinito", Number.POSITIVE_INFINITY, "infinite"],
  ] as const;

  it.each(NOT_BUDGETS)(
    "con un presupuesto %s, el contrato lo rechaza y no se pide nada a la red",
    async (_name, budget, problem) => {
      const { network, counter, asked } = bigPageNetwork(undefined, 24 * MIB);
      const session = await openOver(network);
      // Opening the session already asked for the test path: from here on, nothing more.
      const before = asked.length;
      const error = await rejection(() =>
        readAll(
          session,
          { path: "/grande", recordsPath: "datos" },
          { limits: { maxBytesRead: budget } },
        ),
      );
      expect(error).toMatchObject({
        code: "internal",
        details: {
          reason: "invalid_limits",
          method: "read",
          problems: [{ limit: "maxBytesRead", problem }],
        },
      });
      expect(asked.slice(before)).toEqual([]);
      expect(counter.pulled).toBe(0);
    },
  );

  it.each(NOT_BUDGETS)(
    "con un presupuesto %s que llegara igual al lector, el tope de 16 MiB por respuesta sigue en pie",
    async (_name, budget) => {
      const { network, counter } = bigPageNetwork(undefined, 24 * MIB);
      const config = assertFieldValues(API_MANIFEST.config.fields, {
        baseUrl: "https://api.ejemplo.test/v1",
        authType: "bearer",
        token: "ficha-de-prueba",
      }) as ApiConfig;
      const options = assertFieldValues(API_MANIFEST.resource.fields, {
        path: "/grande",
        recordsPath: "datos",
      });
      // The reader, as the session calls it, but without going through the contract.
      const error = await rejection(async () => {
        const cursor = await readResource({
          service: { settings: settingsOf(config), network, log: createTestContext().log },
          resource: resourceSettingsOf(options),
          typeOverrides: undefined,
          limits: { ...WIDE, maxBytesRead: budget },
          signal: never,
          onClose: () => {},
        });
        try {
          while ((await cursor.next()) !== null) {
            // It is read to the end or to the error.
          }
        } finally {
          await cursor.close();
        }
      });
      expect(sourceErrorClass(error)).toBe("limit_exceeded");
      expect(toSourceErrorData(error)?.sourceMessage).toBe(
        `the answer went over ${MAX_RESPONSE_BYTES} bytes`,
      );
      expect(counter.pulled).toBeLessThanOrEqual(MAX_RESPONSE_BYTES + PIECE);
      expect(counter.cancelled).toBe(true);
    },
  );
});

describe("un servicio que pide ir más despacio", () => {
  it("un 503 con Retry-After que no se calma es un error de límite, igual que un 429", async () => {
    const { service, open, targets } = await rig();
    service.route("/ocupado-503", (_request, response) => {
      response.writeHead(503, { "retry-after": "0" });
      response.end();
    });
    service.route("/ocupado-429", (_request, response) => {
      response.writeHead(429, { "retry-after": "0" });
      response.end();
    });
    const session = await open();
    for (const status of [503, 429]) {
      const error = await rejection(() => readAll(session, { path: `/ocupado-${status}` }));
      expect(sourceErrorClass(error), String(status)).toBe("limit_exceeded");
      expect(toSourceErrorData(error)?.sourceMessage, String(status)).toBe(
        `HTTP ${status} on GET /ocupado-${status}`,
      );
      // The request and three retries.
      expect(targets(`/ocupado-${status}`), String(status)).toHaveLength(4);
    }
  });

  it("un 503 con Retry-After que pide esperar demasiado se corta en el acto como límite", async () => {
    const { service, open, targets } = await rig();
    service.route("/manana-503", (_request, response) => {
      response.writeHead(503, { "retry-after": "3600" });
      response.end();
    });
    const session = await open();
    const started = Date.now();
    const error = await rejection(() => readAll(session, { path: "/manana-503" }));
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(targets("/manana-503")).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("un 503 sin Retry-After sigue siendo una caída, y no se reintenta", async () => {
    const { service, open, targets } = await rig();
    service.route("/caido-503", (_request, response) => {
      response.writeHead(503);
      response.end();
    });
    const session = await open();
    const error = await rejection(() => readAll(session, { path: "/caido-503" }));
    expect(sourceErrorClass(error)).toBe("unavailable");
    expect(targets("/caido-503")).toHaveLength(1);
  });

  it("un 503 con un Retry-After que no se puede leer es una caída, y no se reintenta", async () => {
    const { service, open, targets } = await rig();
    service.route("/ilegible-503", (_request, response) => {
      response.writeHead(503, { "retry-after": "-1" });
      response.end();
    });
    const session = await open();
    const error = await rejection(() => readAll(session, { path: "/ilegible-503" }));
    expect(sourceErrorClass(error)).toBe("unavailable");
    expect(targets("/ilegible-503")).toHaveLength(1);
  });

  it("un 429 con un Retry-After negativo no se repite en el acto: espera antes", async () => {
    const { service, open, targets } = await rig();
    const controller = new AbortController();
    service.route("/negativo", (_request, response) => {
      response.writeHead(429, { "retry-after": "-1" });
      // Counted from the answer, not from the start: a slow machine does not cancel too early.
      response.end(() => setTimeout(() => controller.abort(new Error("cancelado")), 300));
    });
    const session = await open();
    const error = await rejection(() =>
      readAll(session, { path: "/negativo" }, { signal: controller.signal }),
    );
    expect((error as Error).message).toBe("cancelado");
    expect(targets("/negativo")).toHaveLength(1);
  });

  it("la prueba de conexión sigue la misma regla", async () => {
    const { service, context, config } = await rig();
    service.route("/saturado-503", (_request, response) => {
      response.writeHead(503, { "retry-after": "0" });
      response.end();
    });
    const report = await connector.test(config({ testPath: "/saturado-503" }), context);
    expect(report.steps.at(-1)).toMatchObject({
      step: "read",
      status: "failed",
      error: { errorClass: "limit_exceeded" },
    });
  });
});

async function vi_waitFor(condition: () => boolean, ms = 2_000): Promise<void> {
  const until = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > until) throw new Error("the condition never came true");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("la falla de fondo de un unavailable", () => {
  /** What the server sends and cannot reach any error or the log. */
  const SECRET = "marca-del-servidor-7431";

  async function failure(route: Handler) {
    const { service, open, logs } = await rig();
    service.route("/falla", route);
    const session = await open();
    const error = await rejection(() => readAll(session, { path: "/falla" }));
    const data = toSourceErrorData(error);
    expect(JSON.stringify([data, logs.logged])).not.toContain(SECRET);
    return { data, logged: logs.logged.map(({ level, fields }) => ({ level, ...fields })) };
  }

  it("la conexión cortada a mitad del cuerpo deja su código", async () => {
    const { data, logged } = await failure((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      // It is cut when the chunk has already gone out: the client receives the headers, the chunk
      // and the cut.
      response.write(`["${SECRET}",`, () => response.socket?.destroy());
    });
    expect(data).toMatchObject({
      errorClass: "unavailable",
      sourceMessage: "the answer could not be read (ECONNRESET)",
    });
    expect(logged).toEqual([{ level: "warn", stage: "body", code: "ECONNRESET" }]);
  });

  it("la conexión cortada antes de responder deja su código", async () => {
    const { data, logged } = await failure((request) => {
      request.socket.destroy();
    });
    expect(data?.errorClass).toBe("unavailable");
    expect(logged).toEqual([{ level: "warn", stage: "request", code: "ECONNRESET" }]);
  });

  // The limit of what is known: the network gateway does not hand the body the reader's error, and
  // halfway through the response a malformed chunk looks like a cut connection (ADR 0145).
  it("un trozo mal formado a mitad del cuerpo se ve como un corte", async () => {
    const { logged } = await failure((request) => {
      const head = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n1\r\n[\r\n";
      request.socket.write(head, () => request.socket.write(`${SECRET}\r\n`));
    });
    expect(logged).toEqual([{ level: "warn", stage: "body", code: "ECONNRESET" }]);
  });

  it("una respuesta que no se puede leer deja el código del lector, no sus bytes", async () => {
    const { data, logged } = await failure((request) => {
      request.socket.end(`HTTP/1.1 ${SECRET}\r\n\r\n`);
    });
    expect(data?.errorClass).toBe("unavailable");
    expect(logged).toEqual([
      { level: "warn", stage: "request", code: expect.stringMatching(/^HPE_[A-Z_]+$/) },
    ]);
  });

  it("un estado imposible deja el número", async () => {
    const { data, logged } = await failure((request) => {
      request.socket.end(`HTTP/1.1 777 ${SECRET}\r\ncontent-length: 0\r\n\r\n`);
    });
    expect(data?.errorClass).toBe("unavailable");
    expect(logged).toEqual([{ level: "warn", stage: "request", status: 777 }]);
  });

  it("un 5xx deja el estado, no el cuerpo", async () => {
    const { data, logged } = await failure((_request, response) => {
      response.writeHead(500, { "content-type": "text/plain" });
      response.end(SECRET);
    });
    expect(data?.errorClass).toBe("unavailable");
    expect(logged).toEqual([{ level: "warn", stage: "status", status: 500 }]);
  });

  it("demasiadas redirecciones dejan el estado, no la dirección", async () => {
    const { data, logged } = await failure((_request, response) => {
      response.writeHead(302, { location: `${SERVICE_PREFIX}/falla?${SECRET}` });
      response.end();
    });
    expect(data).toMatchObject({
      errorClass: "unavailable",
      sourceMessage: "HTTP 302 after 5 redirections",
    });
    expect(logged).toEqual([{ level: "warn", stage: "redirect", status: 302 }]);
  });

  it("al abrir, un 5xx de la ruta de prueba deja el estado", async () => {
    const { service, open, logs } = await rig();
    service.route("/", (_request, response) => {
      response.writeHead(502);
      response.end(SECRET);
    });
    expect(sourceErrorClass(await rejection(() => open()))).toBe("unavailable");
    expect(logs.logged.map((line) => line.fields)).toEqual([{ stage: "status", status: 502 }]);
  });

  it("un límite no deja línea de falla", async () => {
    const { data, logged } = await failure((_request, response) => {
      response.writeHead(429, { "retry-after": "3600" });
      response.end();
    });
    expect(data?.errorClass).toBe("limit_exceeded");
    expect(logged).toEqual([]);
  });

  it("el código es el de la causa más honda, y solo si tiene forma de código", () => {
    const deep = { code: "ERR_STREAM_PREMATURE_CLOSE" };
    expect(underlyingCode({ code: "ABORT_ERR", cause: deep })).toBe("ERR_STREAM_PREMATURE_CLOSE");
    expect(underlyingCode({ code: "ECONNRESET", cause: { code: SECRET } })).toBe("ECONNRESET");
    expect(underlyingCode(new Error(SECRET))).toBeUndefined();
    const loop: { code: string; cause?: unknown } = { code: "EPIPE" };
    loop.cause = loop;
    expect(underlyingCode(loop)).toBe("EPIPE");
  });
});
