/**
 * A test context: what a connector receives from the app, but fake. The network knows only the
 * names the test gives it, and the log keeps what the connector wrote so the test can check it.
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
  /** Names the test network knows how to resolve, with their address. */
  readonly hosts?: Readonly<Record<string, string>>;
  /** The servers behind a name, by `_service._tcp.name`. */
  readonly services?: Readonly<Record<string, readonly NetworkTarget[]>>;
  /** Addresses the test network rejects, as destination validation would. */
  readonly blockedAddresses?: readonly string[];
  /** The `fetch` the connector will see. Without this, every request fails. */
  readonly fetch?: ConnectorNetwork["fetch"];
}

export interface TestContext extends ConnectorContext {
  /** What the connector wrote in the log. */
  readonly logged: readonly LoggedLine[];
  /** The destinations the connector asked for, in order. */
  readonly endpoints: readonly NetworkEndpoint[];
  /** Cancels everything in progress with this context. */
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
