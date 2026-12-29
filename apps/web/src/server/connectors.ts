/**
 * The connectors installed in this app and the dependencies of the connection service.
 *
 * This file names no connector. Those the app carries are the `packages/connector-*` packages:
 * `.pnpmfile.cjs` adds them on installing and `connectors.generated.ts` (which is generated on
 * every build, test and development start, and is not committed) imports them. Adding a connector
 * is creating its folder (ADR 0081): neither this file, nor the routes, nor the screens change,
 * because everything of its own comes from its manifest. A package's function may create one or a
 * list: several connection types with the same code (ADR 0233).
 */
import {
  type AnyConnector,
  type ConnectorRegistry,
  createConnectorRegistry,
} from "@mixto/connectors";
import { createLogger } from "@mixto/core";
import { getSecurityLog } from "./auth/instance";
import { connectionTestLimitsFrom } from "./auth/rate-limit";
import { getConfig } from "./config";
import { createConnectionTestGuard } from "./connection-test-limit";
import type { ConnectionTestDeps } from "./connections";
import { getConnectorNetwork } from "./connector-network";
import { INSTALLED_CONNECTORS, type InstalledConnector } from "./connectors.generated";
import { getDb } from "./db";
import { getFileStore, getMaterializationStore } from "./platform";
import { getSecretBox } from "./secrets";

function isFactory(value: unknown): value is () => AnyConnector | readonly AnyConnector[] {
  return typeof value === "function";
}

/**
 * Creates what a package brings; if it does not meet what its `package.json` says, the error names
 * it.
 */
function createInstalled(entry: InstalledConnector): readonly AnyConnector[] {
  const create = entry.exports[entry.factory];
  if (!isFactory(create)) {
    throw new Error(
      `${entry.package} no exporta la función "${entry.factory}" que declara en "mixto.factory"`,
    );
  }
  const created = [create()].flat();
  if (created.length === 0) {
    throw new Error(`${entry.package}: la función "${entry.factory}" no creó ningún conector`);
  }
  return created;
}

/**
 * Builds the registry with the installed connectors. A connector that cannot be created or that
 * repeats another's id is an error that names its package: it is never skipped or overwrites
 * another in silence.
 */
export function buildConnectorRegistry(
  installed: readonly InstalledConnector[] = INSTALLED_CONNECTORS,
): ConnectorRegistry {
  const registry = createConnectorRegistry();
  const owners = new Map<string, string>();
  for (const entry of installed) {
    for (const connector of createInstalled(entry)) {
      const id = connector.manifest.id;
      const owner = owners.get(id);
      if (owner !== undefined) {
        throw new Error(`${entry.package} repite el id "${id}", que ya usa ${owner}`);
      }
      registry.register(connector);
      owners.set(id, entry.package);
    }
  }
  return registry;
}

const holder = globalThis as typeof globalThis & { __mixtoConnectorRegistry?: ConnectorRegistry };

/**
 * The registry of the installation, one per process. If there is already one in the process, that
 * one is used: the end-to-end walkthroughs leave it built with a fake connector before the app
 * starts (`e2e/conectores-de-prueba.ts`), without the app carrying test code.
 */
export function getConnectorRegistry(): ConnectorRegistry {
  if (!holder.__mixtoConnectorRegistry) {
    holder.__mixtoConnectorRegistry = buildConnectorRegistry();
  }
  return holder.__mixtoConnectorRegistry;
}

/** What the connection service needs, with the real network and the box of secrets. */
export function getConnectionDeps(requestId?: string): ConnectionTestDeps {
  const config = getConfig();
  const logger = createLogger({ level: config.LOG_LEVEL });
  const db = getDb();
  return {
    db,
    box: getSecretBox(),
    registry: getConnectorRegistry(),
    network: getConnectorNetwork(),
    logger: requestId === undefined ? logger : logger.child({ requestId }),
    files: getFileStore(),
    store: getMaterializationStore(),
    testGuard: createConnectionTestGuard({
      db,
      logger,
      limits: connectionTestLimitsFrom(config),
      securityLog: getSecurityLog(),
      request: { requestId },
    }),
  };
}
