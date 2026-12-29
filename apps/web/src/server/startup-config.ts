/**
 * Everything the configuration has to meet for the app to start, without connecting to anything.
 * Startup runs it (`instrumentation-node.ts`) and `ops/check-config.mjs` runs it before updating,
 * with the new version and the previous one still running. A new startup rule is added here, and
 * that way both see it.
 */
import { loadConfig } from "@mixto/core";
import { assertDatabaseTransport } from "@mixto/db";
import { connectorInstallation, connectorNetworkPolicy } from "./connector-network";

/**
 * Throws `config_invalid` with what is not valid, naming each variable and without repeating its
 * value.
 */
export function checkStartupConfig(env: Record<string, string | undefined>) {
  const config = loadConfig(env);
  // The database password travels on each connection: towards another machine, encrypted and
  // verified, in both modes (ADR 0120).
  assertDatabaseTransport(config);
  // The destination rule of the connectors is built already: a range that cannot be read stops
  // startup.
  const network = connectorNetworkPolicy(config);
  // And the list of the installation's own services (ADR 0121): an entry that cannot be read, or a
  // database the driver cannot open, too. Their names are resolved on using it.
  const installation = connectorInstallation(config);
  return { config, network, installation };
}
