/**
 * La puerta a la red de los conectores, una por proceso, con la regla de destinos de la
 * instalación (`CONNECTOR_PRIVATE_NETWORKS` y `CONNECTOR_BLOCKED_NETWORKS`) y la lista de sus
 * propios servicios, que no se alcanzan nunca (ADR 0121). Todo conector sale a la red por aquí:
 * los paquetes de conectores no abren conexiones por su cuenta.
 */
import type { ConnectorNetwork } from "@mixto/connectors";
import {
  createGuardedNetwork,
  type GuardedNetworkOptions,
  type Installation,
  installationFrom,
  type NetworkPolicy,
  networkPolicyFrom,
  type ServiceAddress,
} from "@mixto/connectors/network";
import {
  type AppConfig,
  AppError,
  type ConfigProblem,
  configInvalidError,
  createLogger,
  type Logger,
  readRedisUrl,
} from "@mixto/core";
import { readDatabaseTransport } from "@mixto/db";
import { s3RequestHost } from "@mixto/platform";
import { getConfig } from "./config";

type NetworkSettings = Pick<AppConfig, "CONNECTOR_PRIVATE_NETWORKS" | "CONNECTOR_BLOCKED_NETWORKS">;

/**
 * La regla de destinos que dice la configuración. La configuración ya revisó la forma de las
 * variables; si aun así un rango no se puede leer, el error nombra la variable, como al arrancar.
 */
export function connectorNetworkPolicy(config: NetworkSettings): NetworkPolicy {
  const result = networkPolicyFrom({
    privateNetworks: config.CONNECTOR_PRIVATE_NETWORKS,
    blocked: config.CONNECTOR_BLOCKED_NETWORKS,
  });
  if (result.ok) return result.policy;
  const lines = result.problems.map((p) => `  - ${p.variable} ${p.problem}`).join("\n");
  throw new AppError("config_invalid", `Invalid configuration, the app will not start:\n${lines}`, {
    details: { problems: result.problems },
  });
}

type InstallationSettings = Pick<
  AppConfig,
  | "DATABASE_URL"
  | "S3_ENDPOINT"
  | "S3_BUCKET"
  | "S3_URL_STYLE"
  | "REDIS_URL"
  | "APP_URL"
  | "PORT"
  | "CONNECTOR_INSTALLATION_SERVICES"
  | "CONNECTOR_INSTALLATION_ALLOW"
>;

/** El servidor y el puerto de una dirección http o https: el puerto escrito o el del protocolo. */
function webAddress(url: URL): ServiceAddress {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return { host: url.hostname, port };
}

/**
 * La lista de los servicios de la propia instalación, desde la configuración (ADR 0121). Cada
 * servidor se lee de quien conecta, no de una copia de su lógica: la base, del conductor de
 * Postgres (`readDatabaseTransport`, que junta `?host=`, `PGHOST` y `PGPORT`); el almacén, del
 * propio almacén (`s3RequestHost`, que en estilo `virtual` es `<contenedor>.<servidor>`). Si algo
 * no se puede leer, el arranque se detiene nombrando la variable.
 */
export function connectorInstallation(config: InstallationSettings): Installation {
  const problems: ConfigProblem[] = [];
  const database = readDatabaseTransport(config.DATABASE_URL);
  if (database === undefined) {
    problems.push({
      variable: "DATABASE_URL",
      problem: "could not be read by the database driver: check its sslmode and ssl settings",
    });
  }
  const files: ServiceAddress[] = [];
  if (config.S3_ENDPOINT !== undefined) {
    const endpoint = new URL(config.S3_ENDPOINT);
    files.push(webAddress(endpoint));
    if (config.S3_URL_STYLE === "virtual" && config.S3_BUCKET !== undefined) {
      const host = s3RequestHost({
        endpoint: config.S3_ENDPOINT,
        bucket: config.S3_BUCKET,
        urlStyle: config.S3_URL_STYLE,
      });
      files.push(webAddress(new URL(`${endpoint.protocol}//${host}`)));
    }
  }
  const redis = config.REDIS_URL === undefined ? undefined : readRedisUrl(config.REDIS_URL);
  const result = installationFrom({
    database: database === undefined ? undefined : { host: database.host, port: database.port },
    files,
    cache: redis === undefined ? undefined : { host: redis.host, port: redis.port },
    app: webAddress(new URL(config.APP_URL)),
    listenPort: config.PORT,
    declared: config.CONNECTOR_INSTALLATION_SERVICES,
    allow: config.CONNECTOR_INSTALLATION_ALLOW,
  });
  if (!result.ok) problems.push(...result.problems);
  if (problems.length > 0 || !result.ok) throw configInvalidError(problems);
  return result.installation;
}

/** Cómo se arma la puerta: la regla, la lista de la instalación y dónde avisa lo que falla. */
export function connectorNetworkOptions(
  config: NetworkSettings & InstallationSettings,
  logger: Logger,
): GuardedNetworkOptions {
  return {
    policy: connectorNetworkPolicy(config),
    installation: connectorInstallation(config),
    // Con un nombre de la lista que no resuelve se cae toda conexión a una red privada: quien
    // administra tiene que saber cuál y de qué variable sale.
    onInstallationUnresolved: (problem) =>
      logger.warn("connector.installation_unresolved", { ...problem }),
  };
}

const holder = globalThis as typeof globalThis & { __mixtoConnectorNetwork?: ConnectorNetwork };

export function getConnectorNetwork(): ConnectorNetwork {
  if (holder.__mixtoConnectorNetwork === undefined) {
    const config = getConfig();
    holder.__mixtoConnectorNetwork = createGuardedNetwork(
      connectorNetworkOptions(config, createLogger({ level: config.LOG_LEVEL })),
    );
  }
  return holder.__mixtoConnectorNetwork;
}
