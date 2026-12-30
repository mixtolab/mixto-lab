/**
 * The network gateway with destination checking, against test servers on the machine itself. The
 * names are made up and resolved by a test resolver.
 *
 * The condition of task 4: the metadata addresses are always blocked, also after a redirect or a
 * name that resolves to them.
 */
import http, {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sourceErrorClass, toSourceErrorData } from "../errors";
import { textsIn } from "../testing/leaks";
import { pastedAddresses } from "../testing/pasted-addresses";
import { createGuardedNetwork, type Resolver, type ServiceResolver } from "./guarded-network";
import { DEFAULT_NETWORK_POLICY, networkPolicyFrom } from "./policy";

interface Seen {
  method: string;
  url: string;
  host: string;
  authorization: string | undefined;
  cookie: string | undefined;
  body: string;
}

let server: Server;
let port: number;
let seen: Seen[];

/** A server that answers, redirects wherever asked or returns what it received. */
function handle(req: IncomingMessage, res: ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const url = new URL(req.url ?? "/", "http://servidor");
    const record: Seen = {
      method: req.method ?? "",
      url: req.url ?? "",
      host: req.headers.host ?? "",
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
      body: Buffer.concat(chunks).toString("utf8"),
    };
    seen.push(record);
    if (url.pathname === "/redirect") {
      const status = Number(url.searchParams.get("status") ?? "302");
      res.writeHead(status, { location: url.searchParams.get("to") ?? "/" });
      res.end("redirigiendo");
      return;
    }
    if (url.pathname === "/loop") {
      res.writeHead(302, { location: "/loop" });
      res.end();
      return;
    }
    if (url.pathname === "/echo") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(record));
      return;
    }
    if (url.pathname === "/empty") {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain", "set-cookie": ["a=1", "b=2"] });
    res.end("hola");
  });
}

const NAMES: Readonly<Record<string, readonly string[]>> = {
  "datos.ejemplo.test": ["127.0.0.1"],
  "otro.ejemplo.test": ["127.0.0.1"],
  "metadatos.ejemplo.test": ["169.254.169.254"],
  "mezclado.ejemplo.test": ["127.0.0.1", "169.254.169.254"],
  "mapeado.ejemplo.test": ["::ffff:169.254.169.254"],
  "seis.ejemplo.test": ["fd00:ec2::254"],
  "compartido.ejemplo.test": ["100.100.100.200"],
  "contenedor.ejemplo.test": ["fd00:ec2::23"],
  "largo.ejemplo.test": ["0:0:0:0:0:0:0:1"],
  "mayusculas.ejemplo.test": ["::FFFF:127.0.0.1"],
  "raro.ejemplo.test": ["127.1"],
};

let rebinds: number;
const resolve: Resolver = async (host) => {
  if (host === "cambiante.ejemplo.test") {
    rebinds += 1;
    return rebinds === 1 ? ["127.0.0.1"] : ["169.254.169.254"];
  }
  const found = NAMES[host];
  if (!found)
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
  return found;
};

const network = createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY, resolve, timeoutMs: 5_000 });

beforeAll(async () => {
  server = createServer(handle);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
});
beforeEach(() => {
  seen = [];
  rebinds = 0;
});

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

async function blocked(run: () => Promise<unknown>): Promise<void> {
  const error = await failure(run);
  expect(sourceErrorClass(error)).toBe("configuration");
  expect(toSourceErrorData(error)?.message).toBe("That destination is not allowed");
}

const METADATA_URLS = [
  "http://169.254.169.254/latest/meta-data/",
  "http://169.254.170.2/v2/credentials",
  "http://100.100.100.200/latest/meta-data/",
  "http://[fd00:ec2::254]/latest/meta-data/",
  "http://[fd00:ec2::23]/v1/credentials",
  "http://[fd00:42::42]/",
  "http://[fd00:a9fe:a9fe::1]/",
  "http://[fd00:c1::a9fe:a9fe]/",
  "http://[::ffff:169.254.169.254]/",
  "http://[::ffff:a9fe:a9fe]/",
  "http://[64:ff9b::a9fe:a9fe]/",
  "http://[2002:a9fe:a9fe::]/",
  "http://[::a9fe:a9fe]/",
  "http://[2a0f:6::5efe:a9fe:a9fe]/",
  // Written as a number, in hexadecimal, in octal or with fewer parts.
  "http://2852039166/latest/meta-data/",
  "http://0xa9fea9fe/",
  "http://0251.0376.0251.0376/",
  "http://169.254.43518/",
  "http://169.254.169.254./",
  "http://metadatos.ejemplo.test/latest/meta-data/",
  "http://contenedor.ejemplo.test/v1/credentials",
  "http://mezclado.ejemplo.test/",
  "http://mapeado.ejemplo.test/",
  "http://seis.ejemplo.test/",
  "http://compartido.ejemplo.test/",
];

describe("condición de la tarea 4: los metadatos se bloquean siempre", () => {
  it("por dirección, en cualquiera de sus formas, y por un nombre que resuelve a ellas", async () => {
    for (const url of METADATA_URLS) await blocked(() => network.fetch(url));
    for (const host of ["169.254.169.254", "[fd00:ec2::254]", "metadatos.ejemplo.test"]) {
      await blocked(() => network.endpoint({ host, port: 80 }));
    }
    expect(seen).toEqual([]);
  });

  it("tras una redirección, con cada código de redirección", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      for (const to of METADATA_URLS) {
        const from = `http://datos.ejemplo.test:${port}/redirect?status=${status}&to=${encodeURIComponent(to)}`;
        await blocked(() => network.fetch(from));
      }
    }
    // Each attempt reached only the first server: the forbidden hop was not tried.
    expect(seen.every((one) => one.url.startsWith("/redirect"))).toBe(true);
    expect(seen).toHaveLength(5 * METADATA_URLS.length);
  });

  it("tras una redirección a otra redirección", async () => {
    const last = encodeURIComponent("http://metadatos.ejemplo.test/");
    const middle = encodeURIComponent(`http://otro.ejemplo.test:${port}/redirect?to=${last}`);
    await blocked(() => network.fetch(`http://datos.ejemplo.test:${port}/redirect?to=${middle}`));
    expect(seen).toHaveLength(2);
  });

  it("un nombre que cambia de dirección no la salta: se conecta a la dirección revisada", async () => {
    const first = await network.endpoint({ host: "cambiante.ejemplo.test", port });
    expect(first).toEqual({ host: "127.0.0.1", port, serverName: "cambiante.ejemplo.test" });
    await blocked(() => network.endpoint({ host: "cambiante.ejemplo.test", port }));
    rebinds = 0;
    const response = await network.fetch(`http://cambiante.ejemplo.test:${port}/echo`);
    expect(await response.json()).toMatchObject({ host: `cambiante.ejemplo.test:${port}` });
    expect(rebinds).toBe(1);
  });

  it("ni abriendo las redes privadas de par en par", async () => {
    const open = networkPolicyFrom({ privateNetworks: "0.0.0.0/0, ::/0" });
    if (!open.ok) throw new Error("policy should parse");
    const wide = createGuardedNetwork({ policy: open.policy, resolve });
    for (const url of METADATA_URLS) await blocked(() => wide.fetch(url));
  });

  it("escrita de forma rara como servidor de una base, con el resolvedor del sistema", async () => {
    // The system reads these forms as an address (number, hexadecimal, octal, fewer parts). What
    // matters: a destination never goes out. Where the system does not read them, there is no
    // server.
    const real = createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY, timeoutMs: 5_000 });
    for (const host of [
      "2852039166",
      "0xa9fea9fe",
      "0251.0376.0251.0376",
      "169.254.43518",
      "0xa9.0xfe.0xa9.0xfe",
      "169.254.169.254.",
      "[::ffff:a9fe:a9fe]",
      "fe80::a9fe:a9fe%eth0",
    ]) {
      const error = await failure(() => real.endpoint({ host, port: 80 }));
      expect(["configuration", "unavailable", "timeout"], host).toContain(sourceErrorClass(error));
    }
  });
});

describe("destinos", () => {
  it("un nombre da la dirección revisada y el nombre para el certificado", async () => {
    expect(await network.endpoint({ host: "Datos.Ejemplo.Test.", port: 5432 })).toEqual({
      host: "127.0.0.1",
      port: 5432,
      serverName: "datos.ejemplo.test",
    });
    expect(await network.endpoint({ host: "[::1]", port: 5432 })).toEqual({
      host: "::1",
      port: 5432,
      serverName: "::1",
    });
  });

  it("entrega la dirección que revisó, escrita de nuevo, no el texto que recibió", async () => {
    const hostOf = async (host: string) => (await network.endpoint({ host, port: 5432 })).host;
    expect(await hostOf("largo.ejemplo.test")).toBe("::1");
    expect(await hostOf("mayusculas.ejemplo.test")).toBe("::ffff:7f00:1");
    expect(await hostOf("0:0:0:0:0:0:0:1")).toBe("::1");
    // What the resolver delivers and is not a whole written address is not used.
    await blocked(() => network.endpoint({ host: "raro.ejemplo.test", port: 5432 }));
  });

  it("con `denyThisMachine` no llega a las direcciones de sus interfaces, públicas o no", async () => {
    const mine = "203.1.113.77";
    const options = {
      policy: DEFAULT_NETWORK_POLICY,
      resolve,
      localAddresses: () => [mine, "2a0f:6:1::9"],
    };
    const strict = createGuardedNetwork({ ...options, denyThisMachine: true });
    for (const host of [mine, "2a0f:6:1::9", "datos.ejemplo.test"]) {
      await blocked(() => strict.endpoint({ host, port: 443 }));
    }
    expect((await strict.endpoint({ host: "203.1.113.78", port: 443 })).host).toBe("203.1.113.78");
    // Without the option, as always: a connection can go to the machine itself.
    const plain = createGuardedNetwork(options);
    expect((await plain.endpoint({ host: mine, port: 443 })).host).toBe(mine);
  });

  it("un nombre que no se resuelve no deja esperando: corta por plazo y al cancelar", async () => {
    const never: Resolver = () => new Promise(() => {});
    const stuck = createGuardedNetwork({
      policy: DEFAULT_NETWORK_POLICY,
      resolve: never,
      timeoutMs: 60,
    });
    const late = await failure(() => stuck.endpoint({ host: "colgado.ejemplo.test", port: 80 }));
    expect(toSourceErrorData(late)).toEqual({
      errorClass: "timeout",
      message: "The server name took too long to resolve",
      sourceMessage: "no answer resolving colgado.ejemplo.test",
    });
    const lateFetch = await failure(() => stuck.fetch("http://colgado.ejemplo.test/ruta"));
    expect(sourceErrorClass(lateFetch)).toBe("timeout");

    const patient = createGuardedNetwork({
      policy: DEFAULT_NETWORK_POLICY,
      resolve: never,
      timeoutMs: 60_000,
    });
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(new Error("cancelada")), 30);
    const aborted = await failure(() =>
      patient.fetch("http://colgado.ejemplo.test/ruta", { signal: controller.signal }),
    );
    expect(aborted).toMatchObject({ message: "cancelada" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  describe("the servers behind a name", () => {
    const record = (name: string, port = 27_017, priority = 0, weight = 0) => ({
      name,
      port,
      priority,
      weight,
    });
    const asking = (resolveService: ServiceResolver, timeoutMs = 5_000) => {
      const { discover } = createGuardedNetwork({
        policy: DEFAULT_NETWORK_POLICY,
        resolve,
        resolveService,
        timeoutMs,
      });
      if (discover === undefined) throw new Error("the network cannot discover");
      return (host: string, service = "mongodb") => discover({ host, service });
    };

    it("asks for the service and returns them in the order the DNS asks for", async () => {
      const queries: string[] = [];
      const discover = asking(async (query) => {
        queries.push(query);
        return [
          record("Tres.Ejemplo.Test.", 3, 20),
          record("dos.ejemplo.test", 2, 10, 5),
          record("uno.ejemplo.test", 1, 10, 50),
        ];
      });
      expect(await discover("Grupo.Ejemplo.Test.")).toEqual([
        { host: "uno.ejemplo.test", port: 1 },
        { host: "dos.ejemplo.test", port: 2 },
        { host: "tres.ejemplo.test", port: 3 },
      ]);
      expect(queries).toEqual(["_mongodb._tcp.grupo.ejemplo.test"]);
    });

    it("does not store the answer: it asks again every time", async () => {
      let turn = 0;
      const discover = asking(async () => {
        turn += 1;
        return [record(`turno-${turn}.ejemplo.test`)];
      });
      expect(await discover("grupo.ejemplo.test")).toMatchObject([
        { host: "turno-1.ejemplo.test" },
      ]);
      expect(await discover("grupo.ejemplo.test")).toMatchObject([
        { host: "turno-2.ejemplo.test" },
      ]);
    });

    it("does not ask for something that is not a name", async () => {
      const discover = asking(() => Promise.reject(new Error("should not ask")));
      for (const host of [
        "",
        "10.0.0.5",
        "::1",
        "a b.test",
        "grupo..test",
        "x/y.test",
        "a@b.test",
      ]) {
        expect(sourceErrorClass(await failure(() => discover(host))), host).toBe("configuration");
      }
      for (const service of ["", "_mongodb", "a.b", "a b"]) {
        const error = await failure(() => discover("grupo.ejemplo.test", service));
        expect(sourceErrorClass(error), service).toBe("configuration");
      }
    });

    it("an answer with an impossible server is not used, not even its good part", async () => {
      for (const bad of [record("malo.test", 0), record("x y.test"), record("a/b.test")]) {
        const discover = asking(async () => [record("bueno.test"), bad]);
        const error = await failure(() => discover("grupo.ejemplo.test"));
        expect(sourceErrorClass(error)).toBe("unavailable");
      }
    });

    it("says why there are no servers, and does not blame the source", async () => {
      const failing = (code: string) =>
        asking(() => Promise.reject(Object.assign(new Error(), { code })));
      const messages: [string, string, string][] = [
        ["ENOTFOUND", "unavailable", "Could not find any server behind that name"],
        ["ENODATA", "unavailable", "Could not find any server behind that name"],
        ["ECONNREFUSED", "unavailable", "The name server could not answer"],
        ["ESERVFAIL", "unavailable", "The name server could not answer"],
        ["ETIMEOUT", "timeout", "The server name took too long to resolve"],
      ];
      for (const [code, errorClass, message] of messages) {
        const error = await failure(() => failing(code)("grupo.ejemplo.test"));
        expect(toSourceErrorData(error), code).toMatchObject({ errorClass, message });
      }
      // A single dot as the target: the service is not available there.
      const none = await failure(() => asking(async () => [record(".")])("grupo.ejemplo.test"));
      expect(toSourceErrorData(none)?.message).toBe("Could not find any server behind that name");
    });

    it("does not wait forever for a name server", async () => {
      const error = await failure(() =>
        asking(() => new Promise(() => {}), 60)("grupo.ejemplo.test"),
      );
      expect(sourceErrorClass(error)).toBe("timeout");
    });

    it("opens nothing on its own: each server is checked later, like one typed by hand", async () => {
      const network = createGuardedNetwork({
        policy: DEFAULT_NETWORK_POLICY,
        resolve,
        resolveService: async () => [record("metadatos.ejemplo.test", 80)],
      });
      const found = await network.discover?.({ host: "grupo.ejemplo.test", service: "mongodb" });
      const [target] = found ?? [];
      if (target === undefined) throw new Error("expected a server");
      await blocked(() => network.endpoint(target));
    });
  });

  it("las redes privadas siguen el ajuste de la instalación", async () => {
    const closed = networkPolicyFrom({ privateNetworks: "deny" });
    if (!closed.ok) throw new Error("policy should parse");
    const strict = createGuardedNetwork({ policy: closed.policy, resolve });
    const error = await failure(() => strict.endpoint({ host: "datos.ejemplo.test", port: 80 }));
    expect(toSourceErrorData(error)).toEqual({
      errorClass: "configuration",
      message: "That destination is not allowed",
      sourceMessage: "datos.ejemplo.test leads to this machine, which connections cannot reach",
    });
    await blocked(() => strict.fetch(`http://datos.ejemplo.test:${port}/ok`));
    expect(seen).toEqual([]);
  });

  it("un nombre que no existe, un puerto o un nombre mal escritos", async () => {
    const missing = await failure(() => network.endpoint({ host: "nadie.ejemplo.test", port: 80 }));
    expect(sourceErrorClass(missing)).toBe("unavailable");
    for (const [host, portNumber] of [
      ["datos.ejemplo.test", 0],
      ["datos.ejemplo.test", 70_000],
      ["datos.ejemplo.test", 1.5],
      ["", 80],
      ["usuario@datos.ejemplo.test", 80],
    ] as const) {
      const error = await failure(() => network.endpoint({ host, port: portNumber }));
      expect(sourceErrorClass(error), `${host}:${portNumber}`).toBe("configuration");
    }
  });

  it("what cannot be a server never reaches the DNS, and the error does not repeat it", async () => {
    const asked: string[] = [];
    const guarded = createGuardedNetwork({
      policy: DEFAULT_NETWORK_POLICY,
      resolve: async (host) => {
        asked.push(host);
        return ["127.0.0.1"];
      },
    });
    const secret = "invented-secret-77";
    for (const host of [...pastedAddresses(secret), `DSN=sales;PWD=${secret}`, `a:${secret}`]) {
      const error = await failure(() => guarded.endpoint({ host, port: 80 }));
      expect(sourceErrorClass(error), host).toBe("configuration");
      expect(textsIn(error).join(" ")).not.toContain(secret);
    }
    expect(asked).toEqual([]);
  });
});

describe("fetch", () => {
  const base = () => `http://datos.ejemplo.test:${port}`;

  it("pide al servidor revisado con el nombre que se escribió", async () => {
    const response = await network.fetch(`${base()}/ok?x=1`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("hola");
    expect(response.headers.get("set-cookie")).toContain("a=1");
    expect(response.url).toBe(`${base()}/ok?x=1`);
    expect(response.redirected).toBe(false);
    expect(seen[0]).toMatchObject({ host: `datos.ejemplo.test:${port}`, url: "/ok?x=1" });
  });

  it("sigue una redirección permitida y lo dice", async () => {
    const response = await network.fetch(`${base()}/redirect?to=/ok`);
    expect(await response.text()).toBe("hola");
    expect(response.redirected).toBe(true);
    expect(response.url).toBe(`${base()}/ok`);
  });

  it("a otro origen no lleva la credencial ni las cookies; al mismo, sí", async () => {
    const headers = { authorization: "Bearer prueba-123", cookie: "sesion=abc" };
    const other = encodeURIComponent(`http://otro.ejemplo.test:${port}/echo`);
    const crossed = await network.fetch(`${base()}/redirect?to=${other}`, { headers });
    const crossedSeen = await crossed.json();
    expect(crossedSeen).not.toHaveProperty("authorization");
    expect(crossedSeen).not.toHaveProperty("cookie");
    const same = await network.fetch(`${base()}/redirect?to=/echo`, { headers });
    expect(await same.json()).toMatchObject({
      authorization: "Bearer prueba-123",
      cookie: "sesion=abc",
    });
    expect(seen[0]).toMatchObject({ authorization: "Bearer prueba-123" });
  });

  it("303 vuelve GET sin cuerpo; 307 repite el método y el cuerpo", async () => {
    const post = { method: "POST", body: "uno=1" };
    const after303 = await network.fetch(`${base()}/redirect?status=303&to=/echo`, post);
    expect(await after303.json()).toMatchObject({ method: "GET", body: "" });
    const after307 = await network.fetch(`${base()}/redirect?status=307&to=/echo`, post);
    expect(await after307.json()).toMatchObject({ method: "POST", body: "uno=1" });
  });

  it("con redirect manual devuelve la redirección; con error, falla", async () => {
    const manual = await network.fetch(`${base()}/redirect?to=/ok`, { redirect: "manual" });
    expect(manual.status).toBe(302);
    expect(manual.headers.get("location")).toBe("/ok");
    const error = await failure(() =>
      network.fetch(`${base()}/redirect?to=/ok`, { redirect: "error" }),
    );
    expect(sourceErrorClass(error)).toBe("configuration");
  });

  it("corta una cadena de redirecciones sin fin", async () => {
    const error = await failure(() => network.fetch(`${base()}/loop`));
    expect(sourceErrorClass(error)).toBe("unavailable");
    expect(seen).toHaveLength(6);
  });

  it("una respuesta sin cuerpo llega sin cuerpo", async () => {
    const response = await network.fetch(`${base()}/empty`);
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it("solo http y https, y sin usuario en la dirección", async () => {
    for (const url of [
      "file:///etc/hosts",
      "ftp://datos.ejemplo.test/",
      "gopher://datos.ejemplo.test/",
      `http://usuario:clave@datos.ejemplo.test:${port}/ok`,
      "no es una dirección",
    ]) {
      const error = await failure(() => network.fetch(url));
      expect(sourceErrorClass(error), url).toBe("configuration");
    }
    const toFile = encodeURIComponent("file:///etc/hosts");
    const error = await failure(() => network.fetch(`${base()}/redirect?to=${toFile}`));
    expect(sourceErrorClass(error)).toBe("configuration");
  });

  it("un servidor que no atiende da una falla de la fuente, y cancelar corta", async () => {
    const closed = createServer();
    await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((done) => closed.close(() => done()));
    const refused = await failure(() => network.fetch(`http://datos.ejemplo.test:${closedPort}/`));
    expect(sourceErrorClass(refused)).toBe("unavailable");

    const controller = new AbortController();
    controller.abort(new Error("cancelada"));
    const aborted = await failure(() =>
      network.fetch(`${base()}/ok`, { signal: controller.signal }),
    );
    expect(aborted).toMatchObject({ message: "cancelada" });
  });
});

describe("la conexión sale directo a la dirección revisada", () => {
  it("no pasa por un intermediario del entorno, que resolvería el nombre por su cuenta", async () => {
    const proxied: string[] = [];
    const proxy = createServer((req, res) => {
      proxied.push(req.url ?? "");
      res.end("intermediario");
    });
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    const proxyPort = (proxy.address() as AddressInfo).port;
    // This is how Node's global agent ends up when the environment says to go out through an
    // intermediary.
    const before = http.globalAgent;
    http.globalAgent = new http.Agent({
      proxyEnv: { HTTP_PROXY: `http://127.0.0.1:${proxyPort}` },
    });
    try {
      const fresh = createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY, resolve });
      const response = await fresh.fetch(`http://datos.ejemplo.test:${port}/ok`);
      expect(await response.text()).toBe("hola");
      const hop = `http://datos.ejemplo.test:${port}/redirect?to=${encodeURIComponent("http://metadatos.ejemplo.test/")}`;
      await blocked(() => fresh.fetch(hop));
      expect(proxied).toEqual([]);
      expect(seen.map((one) => one.url.split("?")[0])).toEqual(["/ok", "/redirect"]);
    } finally {
      http.globalAgent.destroy();
      http.globalAgent = before;
      await new Promise<void>((done) => proxy.close(() => done()));
    }
  });
});

describe("una dirección puede traer una credencial", () => {
  const SECRET = "ficha-que-no-sale";
  const base = () => `http://datos.ejemplo.test:${port}`;

  /** All the error text, causes included: it does not bring the secret or the requested path. */
  function onlyNamesTheServer(error: unknown, label: string): void {
    expect(sourceErrorClass(error), label).not.toBeNull();
    const text = textsIn(error).join("\n");
    expect(text, label).not.toContain(SECRET);
    expect(text, label).not.toContain("/ruta-privada");
  }

  it("ningún error escribe la dirección entera, solo el servidor", async () => {
    const closed = createServer();
    await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((done) => closed.close(() => done()));
    const urls = [
      // An address that cannot be read, with a port out of range.
      `http://datos.ejemplo.test:99999/ruta-privada?token=${SECRET}`,
      // User and password in the address.
      `http://ana:${SECRET}@datos.ejemplo.test:${port}/ruta-privada`,
      // Forbidden destination, by address and by name.
      `http://169.254.169.254/ruta-privada?token=${SECRET}`,
      `http://metadatos.ejemplo.test/ruta-privada?token=${SECRET}`,
      // A name that does not exist and a server that does not answer.
      `http://nadie.ejemplo.test/ruta-privada?token=${SECRET}`,
      `http://datos.ejemplo.test:${closedPort}/ruta-privada?token=${SECRET}`,
    ];
    for (const url of urls) onlyNamesTheServer(await failure(() => network.fetch(url)), url);
  });

  it("una falla al conectar o una respuesta ilegible es una falla de la fuente, sin la dirección", async () => {
    // A server that does not speak HTTP, and one that answers with a status that does not exist.
    const garbage = createTcpServer((socket) => {
      socket.resume();
      socket.end("esto no es una respuesta\r\n\r\n");
    });
    const odd = createTcpServer((socket) => {
      socket.once("data", () => socket.end("HTTP/1.1 999 Raro\r\ncontent-length: 0\r\n\r\n"));
    });
    await new Promise<void>((done) => garbage.listen(0, "127.0.0.1", done));
    await new Promise<void>((done) => odd.listen(0, "127.0.0.1", done));
    const portOf = (one: { address(): unknown }) => (one.address() as AddressInfo).port;
    const cases: [string, string][] = [
      [`http://datos.ejemplo.test:${portOf(garbage)}`, "The server's answer could not be read"],
      [`http://datos.ejemplo.test:${portOf(odd)}`, "The server answered with an invalid status"],
      // Asking for a secure connection to a port that does not speak it.
      [`https://datos.ejemplo.test:${port}`, "Could not connect to the server"],
    ];
    try {
      for (const [origin, message] of cases) {
        const error = await failure(() => network.fetch(`${origin}/ruta-privada?token=${SECRET}`));
        expect(toSourceErrorData(error), origin).toMatchObject({
          errorClass: "unavailable",
          message,
        });
        onlyNamesTheServer(error, origin);
      }
    } finally {
      await new Promise<void>((done) => garbage.close(() => done()));
      await new Promise<void>((done) => odd.close(() => done()));
    }
  });

  it("tampoco tras una redirección que lleva la credencial o no se puede leer", async () => {
    const targets = [
      `http://[no-cierra/ruta-privada?token=${SECRET}`,
      `http://ana:${SECRET}@otro.ejemplo.test:${port}/ruta-privada`,
      `http://metadatos.ejemplo.test/ruta-privada?token=${SECRET}`,
    ];
    for (const target of targets) {
      const url = `${base()}/redirect?to=${encodeURIComponent(target)}`;
      const error = await failure(() => network.fetch(url));
      onlyNamesTheServer(error, target);
    }
    const invalid = await failure(() =>
      network.fetch(`${base()}/redirect?to=${encodeURIComponent(targets[0] ?? "")}`),
    );
    expect(toSourceErrorData(invalid)).toEqual({
      errorClass: "unavailable",
      message: "The server answered with an invalid redirection",
      sourceMessage: "invalid redirection from datos.ejemplo.test",
    });
  });
});
