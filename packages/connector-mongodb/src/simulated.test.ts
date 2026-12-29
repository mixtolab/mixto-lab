/**
 * De qué servidor se lee cuando hay un conjunto de réplicas, y que ninguno se alcance sin pasar por
 * la puerta a la red; y qué pasa con un servidor sin control de acceso o que deja de contestar.
 *
 * Contra servidores de mentira, porque los nombres que anuncian los elige la prueba. Un conjunto de
 * verdad se probó a mano (ADR 0278).
 */
import { type ConnectorContext, SourceError } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { afterEach, describe, expect, it } from "vitest";
import { createMongodbConnector } from "./connector";
import type { MongodbConfig } from "./settings";
import { testContext } from "./testing/database";
import { readAll } from "./testing/read";
import { type SimulatedServer, startSimulatedServer } from "./testing/simulated-server";

const connector = createMongodbConnector();
const started: SimulatedServer[] = [];

async function server(name: string): Promise<SimulatedServer> {
  const one = await startSimulatedServer(name);
  started.push(one);
  return one;
}

afterEach(async () => {
  await Promise.all(started.splice(0).map((one) => one.close()));
});

const addressOf = (one: SimulatedServer) => `127.0.0.1:${one.port}`;

/** Deja al primero como principal y a los demás como copias, y que todos se anuncien. */
function joinSet(primary: SimulatedServer, ...copies: SimulatedServer[]): void {
  const hosts = [primary, ...copies].map(addressOf);
  const common = { setName: "conjunto", hosts, primary: addressOf(primary) };
  primary.hello = { ...common, isWritablePrimary: true, secondary: false };
  for (const copy of copies) copy.hello = { ...common, isWritablePrimary: false, secondary: true };
}

function configOf(servers: string, more: Partial<MongodbConfig> = {}): MongodbConfig {
  return {
    servers,
    database: "ventas",
    authType: "none",
    readFrom: "primary",
    sslMode: "disable",
    ...more,
  };
}

/** Lee la única colección y dice qué servidor contestó. */
async function whoAnswers(config: MongodbConfig, context?: ConnectorContext): Promise<unknown> {
  const { rows } = await readAll(config, { options: { collection: "servidor" } }, context);
  return rows[0]?.[0];
}

async function failureOf(work: Promise<unknown>): Promise<SourceError> {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof SourceError)) throw new Error("expected a source error", { cause: error });
  return error;
}

describe("de qué servidor se lee", () => {
  it("un servidor suelto contesta él mismo", async () => {
    expect(await whoAnswers(configOf(addressOf(await server("solo"))))).toBe("solo");
  });

  it("desde una copia encuentra al principal", async () => {
    const [primary, copy] = [await server("principal"), await server("copia")];
    joinSet(primary, copy);
    expect(await whoAnswers(configOf(addressOf(copy)))).toBe("principal");
  });

  it("si se pide una copia, desde el principal la encuentra", async () => {
    const [primary, copy] = [await server("principal"), await server("copia")];
    joinSet(primary, copy);
    const config = configOf(addressOf(primary), { readFrom: "secondary" });
    expect(await whoAnswers(config)).toBe("copia");
  });

  it("si se pide una copia y ninguna contesta, lee del principal", async () => {
    const [primary, copy] = [await server("principal"), await server("copia")];
    joinSet(primary, copy);
    await copy.close();
    const config = configOf(addressOf(primary), { readFrom: "secondary" });
    expect(await whoAnswers(config)).toBe("principal");
  });

  it("si el primero de la lista no contesta, sigue con el segundo", async () => {
    const [down, up] = [await server("caído"), await server("arriba")];
    await down.close();
    expect(await whoAnswers(configOf(`${addressOf(down)}, ${addressOf(up)}`))).toBe("arriba");
  });

  it("un servidor que se está preparando no sirve, y el error lo dice", async () => {
    const starting = await server("partiendo");
    starting.hello = { setName: "conjunto", isWritablePrimary: false, secondary: false, hosts: [] };
    const error = await failureOf(whoAnswers(configOf(addressOf(starting))));
    expect(error.errorClass).toBe("unavailable");
  });

  it("si al principal no se llega, dice cuál es y qué hacer", async () => {
    const [primary, copy] = [await server("principal"), await server("copia")];
    joinSet(primary, copy);
    await primary.close();
    const error = await failureOf(whoAnswers(configOf(addressOf(copy))));
    expect(error.errorClass).toBe("unavailable");
    expect(error.sourceMessage).toContain(addressOf(primary));
    expect(error.help?.text.es).toContain("leer de una copia");
    const report = await connector.test(configOf(addressOf(copy)), testContext());
    expect(report.ok).toBe(false);
  });
});

describe("los nombres que anuncia el conjunto", () => {
  /** La puerta real, anotando qué se le pide. */
  function watched(denied: ReadonlySet<string>) {
    const asked: string[] = [];
    const base = testContext();
    const network = createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY });
    const context: ConnectorContext = {
      ...base,
      network: {
        ...network,
        endpoint(target) {
          asked.push(`${target.host}:${target.port}`);
          if (denied.has(`${target.host}:${target.port}`)) {
            return Promise.reject(new SourceError("configuration", "The destination is blocked"));
          }
          return network.endpoint(target);
        },
      },
    };
    return { asked, context };
  }

  it("pasan por la puerta a la red: a uno que no se permite nunca se le conecta", async () => {
    const [internal, copy] = [await server("interno"), await server("copia")];
    joinSet(internal, copy);
    const { asked, context } = watched(new Set([addressOf(internal)]));
    await failureOf(whoAnswers(configOf(addressOf(copy)), context));
    expect(asked).toEqual([addressOf(copy), addressOf(internal)]);
    expect(copy.connections).toBeGreaterThan(0);
    expect(internal.connections).toBe(0);
  });

  it("la puerta real no deja llegar a la dirección de los datos de la máquina", async () => {
    const copy = await server("copia");
    const metadata = "169.254.169.254:80";
    copy.hello = {
      setName: "conjunto",
      isWritablePrimary: false,
      secondary: true,
      hosts: [metadata],
      primary: metadata,
    };
    const { asked, context } = watched(new Set());
    const error = await failureOf(whoAnswers(configOf(addressOf(copy)), context));
    expect(asked).toEqual([addressOf(copy), metadata]);
    expect(error.errorClass).toBe("unavailable");
  });

  it("no sigue una lista sin fin", async () => {
    const copy = await server("copia");
    const names = Array.from({ length: 400 }, (_, i) => `otro-${i}.ejemplo.test:27017`);
    copy.hello = { setName: "conjunto", isWritablePrimary: false, secondary: true, hosts: names };
    const { asked, context } = watched(new Set(names));
    await failureOf(whoAnswers(configOf(addressOf(copy)), context));
    expect(asked).toHaveLength(50);
  });
});

describe("a mongodb+srv:// address", () => {
  const NAME = "grupo.a1b2c.ejemplo.test";
  const ADDRESS = `mongodb+srv://${NAME}/`;

  /**
   * The real network gateway, with a fake DNS the test can change: which servers are behind the
   * name, and which address each one leads to.
   */
  function namesOf(dns: {
    servers: { name: string; port: number }[];
    addresses: Record<string, string>;
  }) {
    const asked: string[] = [];
    const network = createGuardedNetwork({
      policy: DEFAULT_NETWORK_POLICY,
      resolveService: async (query) => {
        asked.push(query);
        return dns.servers.map((one) => ({ ...one, priority: 0, weight: 0 }));
      },
      resolve: async (host) => {
        asked.push(host);
        const address = dns.addresses[host];
        if (address === undefined) throw Object.assign(new Error("no"), { code: "ENOTFOUND" });
        return [address];
      },
    });
    return { asked, context: { ...testContext(), network } satisfies ConnectorContext };
  }

  it("reads from the primary, reaching every server through the gateway", async () => {
    const [primary, copy] = [await server("principal"), await server("copia")];
    const [one, two] = ["nodo-0.a1b2c.ejemplo.test", "nodo-1.a1b2c.ejemplo.test"];
    const hosts = [`${one}:${copy.port}`, `${two}:${primary.port}`];
    const common = { setName: "conjunto", hosts, primary: hosts[1] };
    primary.hello = { ...common, isWritablePrimary: true, secondary: false };
    copy.hello = { ...common, isWritablePrimary: false, secondary: true };
    const { asked, context } = namesOf({
      servers: [
        { name: one, port: copy.port },
        { name: `${two}.`, port: primary.port },
      ],
      addresses: { [one]: "127.0.0.1", [two]: "127.0.0.1" },
    });
    expect(await whoAnswers(configOf(ADDRESS), context)).toBe("principal");
    expect(asked).toEqual([`_mongodb._tcp.${NAME}`, one, two]);
  });

  it("when the DNS changes, the next connection checks what is new and does not reach a forbidden place", async () => {
    const one = await server("solo");
    const node = "nodo-0.a1b2c.ejemplo.test";
    const dns = {
      servers: [{ name: node, port: one.port }],
      addresses: { [node]: "127.0.0.1" } as Record<string, string>,
    };
    const { context } = namesOf(dns);
    expect(await whoAnswers(configOf(ADDRESS), context)).toBe("solo");
    const { connections } = one;

    // The same server now leads to the metadata of the machine.
    dns.addresses[node] = "169.254.169.254";
    const moved = await failureOf(whoAnswers(configOf(ADDRESS), context));
    expect(moved.errorClass).toBe("configuration");
    expect(moved.message).toBe("That destination is not allowed");

    // And so does another name of the same domain.
    dns.servers = [{ name: "nuevo.a1b2c.ejemplo.test", port: one.port }];
    dns.addresses["nuevo.a1b2c.ejemplo.test"] = "169.254.169.254";
    expect((await failureOf(whoAnswers(configOf(ADDRESS), context))).errorClass).toBe(
      "configuration",
    );
    expect(one.connections).toBe(connections);
  });

  it("with a single server of another domain, it connects to none", async () => {
    const one = await server("solo");
    const node = "nodo-0.a1b2c.ejemplo.test";
    const { asked, context } = namesOf({
      servers: [
        { name: node, port: one.port },
        { name: "base.interna.test", port: 27_017 },
      ],
      addresses: { [node]: "127.0.0.1", "base.interna.test": "127.0.0.1" },
    });
    const error = await failureOf(whoAnswers(configOf(ADDRESS), context));
    expect(error.errorClass).toBe("configuration");
    expect(error.sourceMessage).toContain("base.interna.test");
    expect(asked).toEqual([`_mongodb._tcp.${NAME}`]);
    expect(one.connections).toBe(0);
  });

  it("the connection test says at which step a name without servers fails", async () => {
    const { context } = namesOf({ servers: [], addresses: {} });
    const report = await connector.test(configOf(ADDRESS), context);
    expect(report.ok).toBe(false);
    expect(report.steps).toMatchObject([
      { step: "resolve", status: "failed", error: { errorClass: "unavailable" } },
    ]);
  });

  it("when the network cannot look up a name, it says so", async () => {
    const { discover: _, ...network } = createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY });
    const error = await failureOf(whoAnswers(configOf(ADDRESS), { ...testContext(), network }));
    expect(error.errorClass).toBe("configuration");
  });
});

describe("un servidor con el control de acceso apagado", () => {
  it("cuenta como que se puede escribir, digan lo que digan los permisos", async () => {
    const one = await server("solo");
    const config = configOf(addressOf(one));
    expect(await connector.test(config, testContext())).toMatchObject({
      ok: true,
      writeAccess: "not_detected",
    });
    one.accessControl = false;
    expect(await connector.test(config, testContext())).toMatchObject({
      ok: true,
      writeAccess: "detected",
    });
  });
});

describe("un servidor que deja de contestar a medio camino", () => {
  it("el plazo corta la lectura igual", async () => {
    const one = await server("mudo");
    one.silentOn = "find";
    const error = await failureOf(
      readAll(configOf(addressOf(one)), {
        options: { collection: "servidor" },
        limits: { timeoutMs: 500 },
      }),
    );
    expect(error.errorClass).toBe("timeout");
  });

  it("el servidor recibe lo que queda del plazo, por si el corte no le llega", async () => {
    const one = await server("solo");
    await readAll(configOf(addressOf(one)), {
      options: { collection: "servidor" },
      limits: { timeoutMs: 7000 },
    });
    expect(one.lastFind?.maxTimeMS).toBeGreaterThan(0);
    expect(one.lastFind?.maxTimeMS).toBeLessThanOrEqual(7000);
  });
});
