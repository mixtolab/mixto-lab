/**
 * The services of the installation itself, which connections never reach (ADR 0121). The names and
 * addresses are made up and resolved by a test resolver; the addresses of "this machine" are given
 * to the gateway, as the system would give them.
 *
 * The condition: with private networks open, a connection pointing to the app database, the object
 * store or the app itself (by name, by address or after a redirect) is rejected with the blocked
 * destination error, and one to another private address still passes.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sourceErrorClass, toSourceErrorData } from "../errors";
import { parseIp } from "./addresses";
import {
  createGuardedNetwork,
  type GuardedNetworkOptions,
  type InstallationUnresolved,
  type Resolver,
} from "./guarded-network";
import {
  comparesByAddress,
  type Installation,
  type InstallationSettings,
  installationFrom,
  normalizeName,
} from "./installation";
import { DEFAULT_NETWORK_POLICY, networkPolicyFrom } from "./policy";

const NAMES: Record<string, readonly string[]> = {
  // The installation's services, on its private network.
  "base.instalacion.test": ["10.0.0.5"],
  "almacen.instalacion.test": ["10.0.0.6"],
  "bucket.almacen.instalacion.test": ["10.0.0.16"],
  "bi.instalacion.test": ["10.0.0.7"],
  proxy: ["10.0.0.8", "fd00:8::8"],
  "cache.instalacion.test": ["10.0.0.9"],
  // Other names towards the same servers, and other machines of the same network.
  "otro-nombre.ejemplo.test": ["10.0.0.5"],
  "mapeado.ejemplo.test": ["::ffff:10.0.0.5"],
  "vecina.ejemplo.test": ["10.0.0.50"],
  "maquina.ejemplo.test": ["192.168.50.10"],
  // Public addresses: a platform or a provider that share the same one with others.
  "plataforma.ejemplo.test": ["5.6.7.8"],
  "vecino.ejemplo.test": ["5.6.7.8"],
  "xn--bse-qla.proveedor.test": ["5.6.7.10"],
  // The system resolver turns the international name into its ASCII form; this one does not.
  "bäse.proveedor.test": ["5.6.7.10"],
  localhost: ["127.0.0.1", "::1"],
  "otra-base.proveedor.test": ["5.6.7.10"],
  "hacia-ip-escrita.ejemplo.test": ["5.6.7.9"],
  "mixto.ejemplo.test": ["5.6.7.8", "10.0.0.50"],
};

let moves: number;
let lookups: string[];
/** How many times each name was asked in this test. */
const asked = (host: string) => lookups.filter((one) => one === host).length;
const resolve: Resolver = async (host) => {
  lookups.push(host);
  // A DNS that hands out: to each question it answers with only one of the two addresses of the
  // service.
  if (host === "rotativa.instalacion.test") {
    return asked(host) % 2 === 1 ? ["10.0.0.70"] : ["10.0.0.71"];
  }
  // A DNS that fails at times: it answers the first question and then does not.
  if (host === "intermitente.instalacion.test") {
    if (asked(host) === 1) return ["10.0.0.72"];
    throw Object.assign(new Error(`getaddrinfo EAI_AGAIN ${host}`), { code: "EAI_AGAIN" });
  }
  // A service that comes back with another address: the database moves to .61 from the second
  // attempt.
  if (host === "movil.instalacion.test") {
    moves += 1;
    return moves === 1 ? ["10.0.0.60"] : ["10.0.0.61"];
  }
  const found = NAMES[host];
  if (!found)
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
  return found;
};

/** The addresses of the interfaces of "this machine": a private one, a public one and an IPv6. */
const LOCAL = ["192.168.50.10", "5.6.7.20", "fe80::1", "fd00:50::10"];

function installationOf(settings: InstallationSettings): Installation {
  const result = installationFrom(settings);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.installation;
}

/** The test installation, with private networks open. */
const SERVICES: InstallationSettings = {
  database: { host: "base.instalacion.test", port: 5432 },
  files: [
    { host: "almacen.instalacion.test", port: 9000 },
    { host: "bucket.almacen.instalacion.test", port: 9000 },
  ],
  cache: { host: "cache.instalacion.test", port: 6379 },
  app: { host: "bi.instalacion.test", port: 443 },
  listenPort: 3100,
  declared: "proxy",
};

function networkWith(settings: InstallationSettings, extra: Partial<GuardedNetworkOptions> = {}) {
  return createGuardedNetwork({
    policy: DEFAULT_NETWORK_POLICY,
    installation: installationOf(settings),
    resolve,
    localAddresses: () => LOCAL,
    timeoutMs: 5_000,
    ...extra,
  });
}

const network = networkWith(SERVICES);

/** "allowed", or the error class and its source message. */
async function reach(
  net: ReturnType<typeof createGuardedNetwork>,
  host: string,
  port: number,
): Promise<string> {
  try {
    const endpoint = await net.endpoint({ host, port });
    return `allowed ${endpoint.host}`;
  } catch (error) {
    const data = toSourceErrorData(error);
    if (data === null) throw error;
    return `${data.errorClass}: ${data.sourceMessage ?? ""}`;
  }
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

/** The blocked destination error, naming the installation's service. */
async function blockedAs(run: () => Promise<unknown>, what: string): Promise<void> {
  const error = await failure(run);
  expect(sourceErrorClass(error)).toBe("configuration");
  expect(toSourceErrorData(error)?.message).toBe("That destination is not allowed");
  expect(toSourceErrorData(error)?.sourceMessage).toMatch(new RegExp(`leads to ${what}`));
}

let server: Server;
let port: number;
let seen: string[];

function handle(req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? "/", "http://servidor");
  seen.push(req.url ?? "");
  if (url.pathname === "/redirect") {
    res.writeHead(302, { location: url.searchParams.get("to") ?? "/" });
    res.end();
    return;
  }
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("hola");
}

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
  moves = 0;
  lookups = [];
});

const redirectTo = (to: string) => `http://127.0.0.1:${port}/redirect?to=${encodeURIComponent(to)}`;

describe("condición: los servicios de la instalación, con las redes privadas abiertas", () => {
  it("la base de la app: por nombre, por dirección, por otro nombre y tras una redirección", async () => {
    const database = "this installation's database";
    await blockedAs(
      () => network.endpoint({ host: "base.instalacion.test", port: 5432 }),
      database,
    );
    await blockedAs(() => network.endpoint({ host: "10.0.0.5", port: 5432 }), database);
    await blockedAs(
      () => network.endpoint({ host: "otro-nombre.ejemplo.test", port: 5432 }),
      database,
    );
    await blockedAs(() => network.endpoint({ host: "[::ffff:10.0.0.5]", port: 5432 }), database);
    await blockedAs(() => network.endpoint({ host: "mapeado.ejemplo.test", port: 5432 }), database);
    await blockedAs(
      () => network.fetch(redirectTo("http://base.instalacion.test:5432/")),
      database,
    );
    await blockedAs(() => network.fetch(redirectTo("http://10.0.0.5:5432/")), database);
    // Each attempt reached only the first server: the forbidden hop was not tried.
    expect(seen.every((url) => url.startsWith("/redirect"))).toBe(true);
  });

  it("el almacén de objetos, también el servidor del estilo virtual", async () => {
    const files = "this installation's object storage";
    await blockedAs(
      () => network.endpoint({ host: "almacen.instalacion.test", port: 9000 }),
      files,
    );
    await blockedAs(() => network.endpoint({ host: "10.0.0.6", port: 9000 }), files);
    await blockedAs(() => network.endpoint({ host: "10.0.0.16", port: 9000 }), files);
    await blockedAs(
      () => network.fetch(redirectTo("http://almacen.instalacion.test:9000/")),
      files,
    );
  });

  it("la propia app: su dirección, el puerto en que escucha y tras una redirección", async () => {
    const app = "this installation's app";
    await blockedAs(() => network.fetch("https://bi.instalacion.test/api/health"), app);
    await blockedAs(() => network.endpoint({ host: "10.0.0.7", port: 443 }), app);
    await blockedAs(() => network.fetch(redirectTo("https://bi.instalacion.test/")), app);
    await blockedAs(
      () => network.fetch(redirectTo("http://127.0.0.1:3100/api/internal/tick")),
      app,
    );
    await blockedAs(() => network.endpoint({ host: "localhost", port: 3100 }), app);
  });

  it("la caché y lo declarado en CONNECTOR_INSTALLATION_SERVICES", async () => {
    await blockedAs(
      () => network.endpoint({ host: "cache.instalacion.test", port: 6379 }),
      "this installation's cache",
    );
    // `proxy` goes without a port: the whole server, at all its addresses.
    for (const target of [
      { host: "proxy", port: 8080 },
      { host: "10.0.0.8", port: 80 },
      { host: "[fd00:8::8]", port: 443 },
    ]) {
      await blockedAs(() => network.endpoint(target), "a service of this installation");
    }
  });

  it("una conexión a otra dirección privada sigue pasando, y al mismo servidor en otro puerto", async () => {
    expect(await reach(network, "vecina.ejemplo.test", 5432)).toBe("allowed 10.0.0.50");
    expect(await reach(network, "10.0.0.51", 5432)).toBe("allowed 10.0.0.51");
    // What comes from the configuration is blocked only on its port: the server may be shared.
    expect(await reach(network, "base.instalacion.test", 5433)).toBe("allowed 10.0.0.5");
    expect(await reach(network, "127.0.0.1", 3101)).toBe("allowed 127.0.0.1");
    const response = await network.fetch(`http://127.0.0.1:${port}/`);
    expect(await response.text()).toBe("hola");
  });

  it("vale con cualquier ajuste de las redes privadas, también abiertas de par en par", async () => {
    for (const privateNetworks of ["0.0.0.0/0, ::/0", "10.0.0.0/8", "deny"]) {
      const result = networkPolicyFrom({ privateNetworks });
      if (!result.ok) throw new Error("policy should parse");
      const open = networkWith(SERVICES, { policy: result.policy });
      expect(await reach(open, "10.0.0.5", 5432), privateNetworks).toBe(
        "configuration: 10.0.0.5 leads to this installation's database, which connections cannot reach",
      );
    }
  });

  it("lo que se bloquea siempre sigue primero, aunque la lista no se pueda resolver", async () => {
    const broken = networkWith({ ...SERVICES, declared: "no-existe.instalacion.test" });
    expect(await reach(broken, "169.254.169.254", 80)).toBe(
      "configuration: 169.254.169.254 leads to a cloud metadata address, which connections cannot reach",
    );
  });
});

describe("esta máquina es un solo destino", () => {
  const local = networkWith({
    database: { host: "localhost", port: 5595 },
    app: { host: "localhost", port: 3100 },
    listenPort: 3100,
  });

  it("el puerto de un servicio local se bloquea en cada dirección de la máquina", async () => {
    for (const host of [
      "127.0.0.1",
      "127.0.0.2",
      "[::1]",
      "[::ffff:127.0.0.1]",
      "192.168.50.10",
      "maquina.ejemplo.test",
      "[fd00:50::10]",
      // A public address of an interface of this machine is also this machine.
      "5.6.7.20",
    ]) {
      expect(await reach(local, host, 5595), host).toBe(
        `configuration: ${host.replace(/^\[|\]$/g, "")} leads to this installation's database, which connections cannot reach`,
      );
      expect(await reach(local, host, 3100), host).toMatch(/leads to this installation's app/);
    }
  });

  it("los otros puertos de la máquina siguen abiertos: ahí puede tener sus bases quien instala", async () => {
    expect(await reach(local, "127.0.0.1", 5432)).toBe("allowed 127.0.0.1");
    expect(await reach(local, "192.168.50.10", 5432)).toBe("allowed 192.168.50.10");
  });

  it("un socket de Unix es esta máquina, en su puerto", async () => {
    const socket = networkWith({ database: { host: "/var/run/postgresql", port: 5432 } });
    expect(await reach(socket, "127.0.0.1", 5432)).toMatch(/this installation's database/);
    expect(await reach(socket, "192.168.50.10", 5432)).toMatch(/this installation's database/);
    expect(await reach(socket, "127.0.0.1", 5433)).toBe("allowed 127.0.0.1");
  });

  it("un servicio declarado entero que es esta máquina la cierra en todos sus puertos", async () => {
    const whole = networkWith({ declared: "maquina.ejemplo.test" });
    expect(await reach(whole, "127.0.0.1", 5432)).toMatch(/a service of this installation/);
    expect(await reach(whole, "192.168.50.10", 22)).toMatch(/a service of this installation/);
    expect(await reach(whole, "10.0.0.50", 22)).toBe("allowed 10.0.0.50");
  });

  it("las direcciones de la máquina se leen en cada intento", async () => {
    let interfaces = ["192.168.50.10"];
    const moving = networkWith({ listenPort: 3100 }, { localAddresses: () => interfaces });
    expect(await reach(moving, "192.168.60.10", 3100)).toBe("allowed 192.168.60.10");
    interfaces = ["192.168.60.10"];
    expect(await reach(moving, "192.168.60.10", 3100)).toMatch(/this installation's app/);
  });
});

describe("direcciones públicas: por nombre (decisión del equipo)", () => {
  const shared = networkWith({
    database: { host: "bäse.proveedor.test", port: 5432 },
    app: { host: "plataforma.ejemplo.test", port: 443 },
  });

  it("otro nombre en la misma dirección pública y puerto no se bloquea", async () => {
    expect(await reach(shared, "vecino.ejemplo.test", 443)).toBe("allowed 5.6.7.8");
    expect(await reach(shared, "otra-base.proveedor.test", 5432)).toBe("allowed 5.6.7.10");
    // Nor the written address: the configuration brings the name, not the IP.
    expect(await reach(shared, "5.6.7.8", 443)).toBe("allowed 5.6.7.8");
  });

  it("el nombre del servicio se bloquea con otra capitalización, punto final o forma IDN", async () => {
    for (const host of [
      "plataforma.ejemplo.test",
      "PLATAFORMA.Ejemplo.Test",
      "plataforma.ejemplo.test.",
    ]) {
      expect(await reach(shared, host, 443), host).toMatch(/this installation's app/);
    }
    for (const host of [
      "bäse.proveedor.test",
      "BÄSE.proveedor.test",
      "xn--bse-qla.proveedor.test",
    ]) {
      expect(await reach(shared, host, 5432), host).toMatch(/this installation's database/);
    }
    await blockedAs(
      () => shared.fetch(redirectTo("https://PLATAFORMA.ejemplo.test./")),
      "this installation's app",
    );
    // On another port, the same name passes: it is compared with its port.
    expect(await reach(shared, "plataforma.ejemplo.test", 8443)).toBe("allowed 5.6.7.8");
  });

  it("la IP pública escrita en la configuración se bloquea, por dirección o por un nombre", async () => {
    const written = networkWith({ database: { host: "5.6.7.9", port: 5432 } });
    for (const host of ["5.6.7.9", "[::ffff:5.6.7.9]", "hacia-ip-escrita.ejemplo.test"]) {
      expect(await reach(written, host, 5432), host).toMatch(/this installation's database/);
    }
    expect(await reach(written, "5.6.7.9", 5433)).toBe("allowed 5.6.7.9");
  });

  it("un nombre con direcciones públicas y privadas a la vez se compara por dirección", async () => {
    // `mixto` gives the platform's shared address and a private one: the private one wins, and by
    // address the public one is the app's.
    expect(await reach(shared, "mixto.ejemplo.test", 443)).toMatch(/this installation's app/);
    expect(await reach(shared, "vecino.ejemplo.test", 443)).toBe("allowed 5.6.7.8");
  });

  it("la decisión vive en una sola función", () => {
    const ip = (text: string) => {
      const parsed = parseIp(text);
      if (!parsed) throw new Error(text);
      return parsed;
    };
    const [publica, privada, local] = [ip("5.6.7.8"), ip("10.0.0.50"), ip("5.6.7.20")];
    const interfaces = [local];
    expect(comparesByAddress([publica], interfaces)).toBe(false);
    expect(comparesByAddress([privada], interfaces)).toBe(true);
    expect(comparesByAddress([publica, privada], interfaces)).toBe(true);
    expect(comparesByAddress([local], interfaces)).toBe(true);
  });
});

describe("los nombres de la lista se resuelven en cada intento", () => {
  it("un servicio que cambia de dirección cuenta desde el intento siguiente, sin guardar nada", async () => {
    const moving = networkWith({ database: { host: "movil.instalacion.test", port: 5432 } });
    expect(await reach(moving, "10.0.0.61", 5432)).toBe("allowed 10.0.0.61");
    expect(await reach(moving, "10.0.0.61", 5432)).toMatch(/this installation's database/);
    expect(await reach(moving, "10.0.0.60", 5432)).toBe("allowed 10.0.0.60");
    expect(lookups.filter((host) => host === "movil.instalacion.test")).toHaveLength(3);
  });

  it("un nombre que no se resuelve rechaza el intento: la variable a la persona, el nombre al registro", async () => {
    const problems: InstallationUnresolved[] = [];
    const broken = networkWith(
      { ...SERVICES, declared: "proxy, no-existe.instalacion.test" },
      { onInstallationUnresolved: (problem) => problems.push(problem) },
    );
    const error = await failure(() => broken.endpoint({ host: "vecina.ejemplo.test", port: 5432 }));
    expect(sourceErrorClass(error)).toBe("unavailable");
    expect(toSourceErrorData(error)).toMatchObject({
      message: "Could not check the destination against this installation's services",
      sourceMessage:
        "a server name from CONNECTOR_INSTALLATION_SERVICES could not be resolved (ENOTFOUND): connections cannot be checked until it resolves, and this installation's log says which name it is",
    });
    // The name is from the installation configuration: it does not reach whoever uses the
    // connection.
    expect(JSON.stringify(toSourceErrorData(error))).not.toContain("no-existe");
    expect(problems).toEqual([
      {
        host: "no-existe.instalacion.test",
        service: "declared",
        variable: "CONNECTOR_INSTALLATION_SERVICES",
        code: "ENOTFOUND",
      },
    ]);
    // A public destination is compared by name: it does not need to resolve the list.
    expect(await reach(broken, "vecino.ejemplo.test", 443)).toBe("allowed 5.6.7.8");
  });

  it("también la base de la app, nombrando DATABASE_URL y no su servidor", async () => {
    const problems: InstallationUnresolved[] = [];
    const broken = networkWith(
      { database: { host: "sin-dns.instalacion.test", port: 5432 } },
      { onInstallationUnresolved: (problem) => problems.push(problem) },
    );
    expect(await reach(broken, "10.0.0.50", 5432)).toBe(
      "unavailable: a server name from DATABASE_URL could not be resolved (ENOTFOUND): connections cannot be checked until it resolves, and this installation's log says which name it is",
    );
    expect(problems.map((problem) => problem.host)).toEqual(["sin-dns.instalacion.test"]);
  });
});

describe("CONNECTOR_INSTALLATION_ALLOW", () => {
  const settings: InstallationSettings = {
    database: { host: "localhost", port: 5595 },
    app: { host: "localhost", port: 3100 },
    listenPort: 3100,
    declared: "proxy, 127.0.0.1:9100",
  };

  it("`database` abre solo la base de la app: el puerto de la app y lo declarado siguen cerrados", async () => {
    const open = networkWith({ ...settings, allow: "database" });
    expect(await reach(open, "127.0.0.1", 5595)).toBe("allowed 127.0.0.1");
    expect(await reach(open, "localhost", 3100)).toMatch(/this installation's app/);
    expect(await reach(open, "127.0.0.1", 9100)).toMatch(/a service of this installation/);
    expect(await reach(open, "proxy", 8080)).toMatch(/a service of this installation/);
  });

  it("`app` abre APP_URL, pero nunca el puerto en que escucha la app", async () => {
    const open = networkWith({
      ...settings,
      app: { host: "bi.instalacion.test", port: 443 },
      allow: "app",
    });
    expect(await reach(open, "bi.instalacion.test", 443)).toBe("allowed 10.0.0.7");
    expect(await reach(open, "127.0.0.1", 3100)).toMatch(/this installation's app/);
  });

  it("sin la salida, la base local queda cerrada", async () => {
    const closed = networkWith(settings);
    expect(await reach(closed, "127.0.0.1", 5595)).toMatch(/this installation's database/);
  });
});

describe("armar la lista", () => {
  it("nombra cada entrada que no se lee y cada servicio que no se puede abrir", () => {
    expect(
      installationFrom({ declared: "proxy, proxy:0, a b, 300.1.2.3", allow: "database, listener" }),
    ).toEqual({
      ok: false,
      problems: [
        {
          variable: "CONNECTOR_INSTALLATION_ALLOW",
          problem: '"listener" is not one of database, files, cache, app',
        },
        {
          variable: "CONNECTOR_INSTALLATION_SERVICES",
          problem:
            '"proxy:0" is not a server name or IP address with an optional port, like proxy:8080',
        },
        {
          variable: "CONNECTOR_INSTALLATION_SERVICES",
          problem:
            '"a b" is not a server name or IP address with an optional port, like proxy:8080',
        },
        {
          variable: "CONNECTOR_INSTALLATION_SERVICES",
          problem:
            '"300.1.2.3" is not a server name or IP address with an optional port, like proxy:8080',
        },
      ],
    });
  });

  it("la propia máquina se nombra por su nombre o por un socket, y lo demás se normaliza", () => {
    const result = installationFrom({
      database: { host: "/tmp", port: 5432 },
      app: { host: "BI.Instalacion.Test.", port: 443 },
      cache: { host: "localhost", port: 6379 },
      listenPort: 3000,
      declared: ["[fd00::5]:8080", "10.0.0.8"],
    });
    expect(result.ok && result.installation.destinations).toEqual([
      { service: "database", host: null, port: 5432 },
      { service: "cache", host: null, port: 6379 },
      { service: "app", host: "bi.instalacion.test", port: 443 },
      { service: "listener", host: null, port: 3000 },
      { service: "declared", host: "fd00::5", port: 8080 },
      { service: "declared", host: "10.0.0.8", port: null },
    ]);
  });

  it("un nombre se compara en una sola forma", () => {
    expect(normalizeName("BÄSE.Proveedor.test.")).toBe("xn--bse-qla.proveedor.test");
    expect(normalizeName("[FD00::5]")).toBe("fd00::5");
  });

  it("sin lista, la puerta hace lo de siempre: el puerto de la base no le importa", async () => {
    const plain = createGuardedNetwork({
      policy: DEFAULT_NETWORK_POLICY,
      resolve,
      timeoutMs: 5_000,
    });
    expect(await reach(plain, "base.instalacion.test", 5432)).toBe("allowed 10.0.0.5");
    expect(lookups).toEqual(["base.instalacion.test"]);
  });
});

describe("revisión", () => {
  const database = "this installation's database";

  it("el nombre de un servicio se rechaza por nombre, aunque el DNS conteste otra dirección a la lista", async () => {
    // The destination and the list are asked separately. With a DNS that hands out, the address the
    // destination receives is not the one the list receives: by address they never match.
    const rotating = networkWith({ database: { host: "rotativa.instalacion.test", port: 5432 } });
    for (const host of [
      "rotativa.instalacion.test",
      "rotativa.instalacion.test",
      "ROTATIVA.Instalacion.Test.",
      "rotativa.instalacion.test",
    ]) {
      await blockedAs(() => rotating.endpoint({ host, port: 5432 }), database);
    }
    await blockedAs(
      () => rotating.fetch(redirectTo("http://rotativa.instalacion.test:5432/")),
      database,
    );
    // On another port the same server still passes, with the address it got.
    expect(await reach(rotating, "rotativa.instalacion.test", 5433)).toMatch(
      /^allowed 10\.0\.0\.7[01]$/,
    );
  });

  it("el nombre de un servicio se rechaza sin esperar a que la lista resuelva", async () => {
    const flaky = networkWith({ database: { host: "intermitente.instalacion.test", port: 5432 } });
    // It is the forbidden destination error, not the "could not be checked" one: the name already
    // says it.
    await blockedAs(
      () => flaky.endpoint({ host: "intermitente.instalacion.test", port: 5432 }),
      database,
    );
    expect(asked("intermitente.instalacion.test")).toBe(1);
  });

  it("un servicio escrito como 0.0.0.0 o :: es esta máquina: quien conecta ahí llega a ella", async () => {
    for (const host of ["0.0.0.0", "::", "[::]", "127.0.0.2", "::ffff:127.0.0.1"]) {
      const result = installationFrom({ database: { host, port: 5595 } });
      expect(result.ok && result.installation.destinations, host).toEqual([
        { service: "database", host: null, port: 5595 },
      ]);
      const any = networkWith({ database: { host, port: 5595 } });
      for (const target of ["127.0.0.1", "[::1]", "localhost", "192.168.50.10"]) {
        await blockedAs(() => any.endpoint({ host: target, port: 5595 }), database);
      }
      expect(await reach(any, "127.0.0.1", 5596), host).toBe("allowed 127.0.0.1");
      expect(await reach(any, "10.0.0.50", 5595), host).toBe("allowed 10.0.0.50");
    }
    const declared = installationFrom({ declared: "0.0.0.0:9100, [::]:9200" });
    expect(declared.ok && declared.installation.destinations).toEqual([
      { service: "declared", host: null, port: 9100 },
      { service: "declared", host: null, port: 9200 },
    ]);
  });

  it("ningún rechazo le entrega a la persona un servidor ni una dirección de la configuración", async () => {
    // What the person did not write and only the installation knows.
    const secret = [
      "base.instalacion.test",
      "almacen.instalacion.test",
      "cache.instalacion.test",
      "bi.instalacion.test",
      "10.0.0.5",
      "10.0.0.6",
      "10.0.0.7",
      "10.0.0.8",
      "10.0.0.9",
      "no-existe",
    ];
    const told = async (net: ReturnType<typeof createGuardedNetwork>, host: string, at: number) =>
      JSON.stringify(toSourceErrorData(await failure(() => net.endpoint({ host, port: at }))));
    const broken = networkWith({ ...SERVICES, declared: "proxy, no-existe.instalacion.test" });
    const answers = [
      // Another name and another way of writing the database address.
      await told(network, "otro-nombre.ejemplo.test", 5432),
      await told(network, "mapeado.ejemplo.test", 5432),
      // Any destination, with a name on the list that does not resolve.
      await told(broken, "vecina.ejemplo.test", 5432),
      await told(broken, "192.168.77.7", 6379),
    ];
    for (const answer of answers) {
      for (const word of secret) expect(answer, word).not.toContain(word);
    }
  });
});
