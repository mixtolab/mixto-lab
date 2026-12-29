/**
 * Un contexto de prueba: lo que un conector recibe de la app, pero de mentira. La red conoce
 * solo los nombres que la prueba le da, y el registro guarda lo que el conector escribió para
 * que la prueba lo pueda revisar.
 */
import type {
  ConnectorContext,
  ConnectorNetwork,
  NetworkEndpoint,
  NetworkTarget,
} from "../connector";
import { SourceError } from "../errors";

export interface LoggedLine {
  readonly level: "debug" | "info" | "warn" | "error";
  readonly msg: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface TestContextOptions {
  /** Nombres que la red de prueba sabe resolver, con su dirección. */
  readonly hosts?: Readonly<Record<string, string>>;
  /** The servers behind a name, by `_service._tcp.name`. */
  readonly services?: Readonly<Record<string, readonly NetworkTarget[]>>;
  /** Direcciones que la red de prueba rechaza, como haría la validación de destinos. */
  readonly blockedAddresses?: readonly string[];
  /** El `fetch` que verá el conector. Sin esto, toda petición falla. */
  readonly fetch?: ConnectorNetwork["fetch"];
}

export interface TestContext extends ConnectorContext {
  /** Lo que el conector escribió en el registro. */
  readonly logged: readonly LoggedLine[];
  /** Los destinos que el conector pidió, en orden. */
  readonly endpoints: readonly NetworkEndpoint[];
  /** Cancela todo lo que esté en curso con este contexto. */
  cancel(): void;
}

export function createTestContext(options: TestContextOptions = {}): TestContext {
  const controller = new AbortController();
  const logged: LoggedLine[] = [];
  const endpoints: NetworkEndpoint[] = [];
  const hosts = options.hosts ?? {};
  const blocked = options.blockedAddresses ?? [];

  const network: ConnectorNetwork = {
    async endpoint(target) {
      const address = Object.hasOwn(hosts, target.host) ? hosts[target.host] : undefined;
      if (address === undefined) {
        throw new SourceError("unavailable", "Could not find the server by its name", {
          sourceMessage: `host not found: ${target.host}`,
        });
      }
      if (blocked.includes(address)) {
        throw new SourceError("configuration", "That destination is not allowed");
      }
      const endpoint = { host: address, port: target.port, serverName: target.host };
      endpoints.push(endpoint);
      return endpoint;
    },
    async discover({ host, service }) {
      const name = `_${service}._tcp.${host}`;
      const services = options.services ?? {};
      const servers = Object.hasOwn(services, name) ? services[name] : undefined;
      if (servers === undefined) {
        throw new SourceError("unavailable", "Could not find any server behind that name", {
          sourceMessage: `no servers for ${name}`,
        });
      }
      return servers;
    },
    fetch:
      options.fetch ??
      (async () => {
        throw new SourceError("unavailable", "This test context has no HTTP");
      }),
  };

  const write =
    (level: LoggedLine["level"]) =>
    (msg: string, fields: Record<string, unknown> = {}): void => {
      logged.push({ level, msg, fields });
    };

  return {
    signal: controller.signal,
    network,
    log: { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") },
    logged,
    endpoints,
    cancel: () => controller.abort(),
  };
}
