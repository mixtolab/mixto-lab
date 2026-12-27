/**
 * Los conectores instalados en esta app y las dependencias del servicio de conexiones.
 *
 * Este archivo no nombra ningún conector. Los que lleva la app son los paquetes
 * `packages/connector-*`: `.pnpmfile.cjs` se los suma al instalar y `connectors.generated.ts`
 * (que se genera en cada build, prueba y arranque de desarrollo, y no se sube) los importa. Sumar
 * un conector es crear su carpeta (ADR 0081): ni este archivo, ni las rutas, ni las pantallas
 * cambian, porque todo lo suyo sale de su manifiesto. La función de un paquete puede crear uno o
 * una lista: varios tipos de conexión con el mismo código (ADR 0233).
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

/** Crea lo que trae un paquete; si no cumple lo que su `package.json` dice, el error lo nombra. */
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
 * Arma el registro con los conectores instalados. Un conector que no se puede crear o que repite
 * el id de otro es un error que nombra su paquete: nunca se salta ni pisa a otro en silencio.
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
 * El registro de la instalación, uno por proceso. Si ya hay uno en el proceso, se usa ese: los
 * recorridos de punta a punta lo dejan armado con un conector de mentira antes de que arranque la
 * app (`e2e/conectores-de-prueba.ts`), sin que la app lleve código de prueba.
 */
export function getConnectorRegistry(): ConnectorRegistry {
  if (!holder.__mixtoConnectorRegistry) {
    holder.__mixtoConnectorRegistry = buildConnectorRegistry();
  }
  return holder.__mixtoConnectorRegistry;
}

/** Lo que necesita el servicio de conexiones, con la red de verdad y la caja de secretos. */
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
